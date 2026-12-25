import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { PrismaService, searchTransaction } from "@projectx/db";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { NativeConnection, Worker } from "@temporalio/worker";

import { ConfigurationError } from "../../config";
import { searchActivities, searchConfig } from "../../worker";

export type IndexingStatus = {
  status: "not_configured" | "retrying" | "running" | "stopped" | "failed";
  /** The missing setting, or what the next attempt waits for */
  reason?: string;
};

type IndexingConfig = ReturnType<typeof searchConfig>;

const MAX_RETRY_MS = 60_000;
const NAMESPACE_TIMEOUT_MS = 10_000;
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

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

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
        this.logger.warn(`Indexing retries in ${wait} ms: ${String(error)}`);
        await delay(wait, undefined, { signal }).catch(() => {});
      }
    }

    const { connection, worker } = started;
    this.worker = worker;
    const running = worker.run();
    // Only a worker that ran and stopped releases its connection
    if (signal.aborted) worker.shutdown();
    this.status = { status: "running" };
    this.logger.log("Indexing is running");
    try {
      await running;
      this.status = { status: "stopped" };
    } catch (error) {
      this.status = { status: "failed" };
      this.logger.error(`The search worker died: ${String(error)}`);
      if (!signal.aborted) this.reportDeath();
    } finally {
      await connection.close().catch((error: unknown) => {
        this.logger.warn(`Temporal connection: ${String(error)}`);
      });
    }
  }

  /** The worker is created after its profile, which every embedding refers to */
  private async start(config: IndexingConfig) {
    const { signal } = this.stopping;
    this.status = { status: "retrying", reason: "profile_unavailable" };
    // Bounded, because a shutdown waits for it
    await searchTransaction(this.prisma, (tx) =>
      tx.embeddingProfile.findUniqueOrThrow({
        where: { id: config.profileId },
        select: { id: true },
      }),
    );
    signal.throwIfAborted();
    this.status = { status: "retrying", reason: "temporal_unavailable" };
    const connection = await NativeConnection.connect({
      address: config.address,
    });
    try {
      signal.throwIfAborted();
      // Worker.create leaks its workflow threads when it can't reach the
      // namespace, and this runs again until it can
      await connection.withDeadline(Date.now() + NAMESPACE_TIMEOUT_MS, () =>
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
          config.profileId,
          config.originHosts,
        ),
        maxConcurrentActivityTaskExecutions: MAX_ACTIVITIES,
        shutdownGraceTime: "30s",
      });
      return { connection, worker };
    } catch (error) {
      await connection.close().catch(() => {});
      throw error;
    }
  }
}
