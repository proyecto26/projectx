import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  Optional,
} from "@nestjs/common";
import { PrismaService, SearchRepositoryService } from "@projectx/db";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { Client } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";

import { ConfigurationError } from "../../config";
import { searchActivities, searchConfig } from "../../worker";
import { QueryEmbedder } from "../products/query-embedder";
import {
  checkEmbeddingWorker,
  IndexingNotReady,
  registeredProfile,
} from "./profile";
import { ensureSchedules } from "./schedules";

export type IndexingStatus = {
  status: "not_configured" | "retrying" | "running" | "stopped" | "failed";
  /** The missing setting, or what indexing waits for */
  reason?: string;
};

type IndexingConfig = ReturnType<typeof searchConfig>;

const MAX_RETRY_MS = 60_000;
const TEMPORAL_TIMEOUT_MS = 10_000;
const SCHEDULE_CHECK_MS = 60_000;
/** Longer than `shutdownGraceTime`, which only asks the activities to stop */
const SHUTDOWN_TIMEOUT_MS = 40_000;
/** They share the 10 database connections of Prisma with the HTTP requests */
const MAX_ACTIVITIES = 5;

/**
 * Runs the `search` queue next to the HTTP API. It starts in the background
 * and keeps retrying, so text search never waits for Temporal, storage or the
 * embedding profile. Nothing is polled before the profile exists.
 */
@Injectable()
export class IndexingWorkerService
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(IndexingWorkerService.name);
  private readonly stopping = new AbortController();
  private worker?: Worker;
  private lifecycle: Promise<void> = Promise.resolve();
  private reportDeath!: () => void;
  /** Resolves when a running worker fails, which it can't recover from */
  readonly died = new Promise<void>((resolve) => {
    this.reportDeath = resolve;
  });
  status: IndexingStatus = { status: "stopped" };

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    /** Only with SEARCH_SEMANTIC_ENABLED */
    @Optional()
    @Inject(QueryEmbedder)
    private readonly embedder?: QueryEmbedder,
  ) {}

  onApplicationBootstrap() {
    let config: IndexingConfig;
    try {
      config = searchConfig(process.env);
    } catch (error) {
      if (!(error instanceof ConfigurationError)) throw error;
      this.status = { status: "not_configured", reason: error.message };
      this.logger.warn(`Indexing is off: ${error.message}`);
      return;
    }
    this.lifecycle = this.run(config);
  }

  async beforeApplicationShutdown() {
    this.stopping.abort();
    // The Temporal runtime also handles the signal and may be ahead
    if (this.worker?.getState() === "RUNNING") this.worker.shutdown();
    // A stuck activity or startup must not keep HTTP from draining
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.logger.warn("The search worker didn't stop in time");
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);
    });
    await Promise.race([this.lifecycle, timeout]);
    clearTimeout(timer);
  }

  private async run(config: IndexingConfig) {
    const { signal } = this.stopping;
    let started: Awaited<ReturnType<typeof this.start>> | undefined;
    for (let wait = 1_000; !started; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
      if (signal.aborted) {
        this.status = { status: "stopped" };
        return;
      }
      try {
        started = await this.start(config);
      } catch (error) {
        if (signal.aborted) continue;
        if (error instanceof IndexingNotReady)
          this.status = { status: "retrying", reason: error.reason };
        this.logger.warn(`Indexing retries in ${wait} ms: ${String(error)}`);
        await delay(wait, undefined, { signal }).catch(() => {});
      }
    }

    const { connection, worker, profileId } = started;
    this.worker = worker;
    const running = worker.run();
    // Only a worker that ran and stopped releases its connection
    if (signal.aborted) worker.shutdown();
    this.status = { status: "running" };
    this.logger.log(`Indexing is running with profile ${profileId}`);
    const finished = new AbortController();
    const schedules = this.maintainSchedules(
      connection,
      config.namespace,
      profileId,
      AbortSignal.any([signal, finished.signal]),
    );
    try {
      await running;
      this.status = { status: "stopped" };
    } catch (error) {
      this.status = { status: "failed" };
      this.logger.error(`The search worker died: ${String(error)}`);
      if (!signal.aborted) this.reportDeath();
    } finally {
      finished.abort();
      await schedules;
      await connection.close().catch((error: unknown) => {
        this.logger.warn(`Temporal connection: ${String(error)}`);
      });
    }
  }

  /**
   * Creates the schedules once the worker runs and puts them back when the
   * Temporal server lost them, which happens on every restart in staging.
   */
  private async maintainSchedules(
    connection: NativeConnection,
    namespace: string,
    profileId: number,
    signal: AbortSignal,
  ) {
    const client = new Client({ connection, namespace });
    const repository = new SearchRepositoryService(this.prisma);
    for (let refresh = true; !signal.aborted; ) {
      try {
        await connection.withDeadline(Date.now() + TEMPORAL_TIMEOUT_MS, () =>
          ensureSchedules(client, profileId, refresh, async () => {
            const released = await repository.releaseDispatches();
            this.logger.log(`Creating schedules, ${released} assets are due`);
          }),
        );
        refresh = false;
        if (!signal.aborted) this.status = { status: "running" };
      } catch (error) {
        if (signal.aborted) return;
        this.status = { status: "running", reason: "schedules_unavailable" };
        this.logger.warn(`The schedules need another try: ${String(error)}`);
      }
      await delay(SCHEDULE_CHECK_MS, undefined, { signal }).catch(() => {});
    }
  }

  /** The worker is created after its profile, which every embedding refers to */
  private async start(config: IndexingConfig) {
    const { signal } = this.stopping;
    this.status = { status: "retrying", reason: "profile_unavailable" };
    const profileId = await registeredProfile(this.prisma, config.profileId);
    signal.throwIfAborted();
    await checkEmbeddingWorker(config.embedImageUrl, profileId, signal);
    signal.throwIfAborted();
    this.status = { status: "retrying", reason: "temporal_unavailable" };
    const connection = await NativeConnection.connect({
      address: config.address,
    });
    try {
      signal.throwIfAborted();
      // Worker.create leaks its workflow threads when it can't reach the
      // namespace, and this runs again until it can
      await connection.withDeadline(Date.now() + TEMPORAL_TIMEOUT_MS, () =>
        connection.workflowService.describeNamespace({
          namespace: config.namespace,
        }),
      );
      signal.throwIfAborted();
      const worker = await Worker.create({
        connection,
        namespace: config.namespace,
        taskQueue: "search",
        workflowsPath: join(__dirname, "../../workflows"),
        activities: searchActivities(
          this.prisma,
          new S3StagingStore(config.storage),
          profileId,
          config.originHosts,
          () => checkEmbeddingWorker(config.embedImageUrl, profileId),
          this.embedder,
        ),
        maxConcurrentActivityTaskExecutions: MAX_ACTIVITIES,
        shutdownGraceTime: "30s",
      });
      return { connection, worker, profileId };
    } catch (error) {
      await connection.close().catch(() => {});
      throw error;
    }
  }
}
