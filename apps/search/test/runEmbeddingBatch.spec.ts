import { EventEmitter, once } from "node:events";
import path from "node:path";
import type {
  Fence,
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
import { ApplicationFailure } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ActivitiesService } from "../src/app/activities/activities.service";
import { runEmbeddingBatch } from "../src/workflows";

const items = [
  { assetId: 1, generation: 1 },
  { assetId: 2, generation: 3 },
];
const input = { items, profileId: 7 };
const interactive = {
  ...input,
  items: items.slice(0, 1),
  lane: "interactive" as const,
};
const taskQueue = "batch-search";
function fixture() {
  const repo = {
    beginAttempt: vi.fn(
      async (fences: Fence[], _id: string, _seconds: number) => ({
        included: fences,
        excluded: [],
      }),
    ),
    exhaustAttempts: vi.fn().mockResolvedValue([]),
    batchOutcome: vi
      .fn()
      .mockResolvedValue(
        items.map((fence) => ({ fence, outcome: "embedded" })),
      ),
  };
  const service = new ActivitiesService(
    {} as ThumbnailReconciliationService,
    repo as unknown as SearchRepositoryService,
  );
  const activities = {
    beginEmbedding: service.beginEmbedding.bind(service),
    exhaustEmbedding: service.exhaustEmbedding.bind(service),
    embeddingOutcomes: service.embeddingOutcomes.bind(service),
  };
  return { repo, activities };
}

describe("runEmbeddingBatch", () => {
  let env: TestWorkflowEnvironment;
  let workflowBundle: { code: string };
  beforeAll(async () => {
    const logger = new DefaultLogger("ERROR");
    Runtime.install({ logger });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: path.join(__dirname, "../src/workflows/index.ts"),
      workflowInterceptorModules: [
        path.join(__dirname, "shortQueueTimeout.ts"),
      ],
      logger,
    });
  }, 180000);
  afterAll(async () => {
    await env?.teardown();
  });

  async function run(
    activities: ReturnType<typeof fixture>["activities"],
    check: () => Promise<void>,
  ) {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(check);
  }

  it("re-admits after worker shutdown with the same dispatch, skips finished items and replays", async () => {
    const { repo, activities } = fixture();
    repo.beginAttempt
      .mockResolvedValueOnce({ included: items, excluded: [] })
      .mockResolvedValueOnce({ included: items.slice(1), excluded: [] });
    const embedAssets = vi
      .fn()
      .mockRejectedValueOnce(
        ApplicationFailure.retryable("shutdown", "WorkerShutdown"),
      )
      .mockResolvedValue({ embedded: 1, failed: [], skipped: [] });
    const bulk = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "embeddings-bulk",
      activities: { embedAssets },
    });
    await bulk.runUntil(() =>
      run(activities, async () => {
        const handle = await env.client.workflow.start(runEmbeddingBatch, {
          workflowId: "shutdown",
          taskQueue,
          args: [input],
        });
        expect(await handle.result()).toHaveLength(2);
        const id = `shutdown/${handle.firstExecutionRunId}/1`;
        expect(repo.beginAttempt.mock.calls).toEqual([
          [items, id, 28800],
          [items, id, 28800],
        ]);
        expect(embedAssets.mock.calls).toEqual([
          [{ ...input, dispatchId: id }],
          [{ ...input, items: items.slice(1), dispatchId: id }],
        ]);
        expect(repo.batchOutcome).toHaveBeenCalledWith(items, 7);
        expect(repo.exhaustAttempts).not.toHaveBeenCalled();
        await Worker.runReplayHistory(
          { workflowBundle },
          await handle.fetchHistory(),
        );
      }),
    );
  }, 60000);

  it("stops on profile mismatch and exhausts only admitted fences", async () => {
    const { repo, activities } = fixture();
    repo.beginAttempt.mockResolvedValue({
      included: items.slice(1),
      excluded: [],
    });
    const embedAssets = vi
      .fn()
      .mockRejectedValue(
        ApplicationFailure.nonRetryable("wrong profile", "ProfileMismatch"),
      );
    const bulk = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: "embeddings-bulk",
      activities: { embedAssets },
    });
    await bulk.runUntil(() =>
      run(activities, async () => {
        await expect(
          env.client.workflow.execute(runEmbeddingBatch, {
            taskQueue,
            workflowId: "mismatch",
            args: [input],
          }),
        ).rejects.toThrow(/workflow execution failed/i);
        expect(embedAssets).toHaveBeenCalledTimes(1);
        expect(repo.exhaustAttempts).toHaveBeenCalledWith(
          items.slice(1),
          repo.beginAttempt.mock.calls[0]?.[1],
          "profile_mismatch",
        );
      }),
    );
  }, 60000);

  it("does not exhaust or reschedule a cancelled dispatch", async () => {
    const { repo, activities } = fixture();
    const events = new EventEmitter();
    const started = once(events, "started");
    repo.beginAttempt.mockImplementationOnce(async () => {
      events.emit("started");
      await once(events, "release");
      return { included: items, excluded: [] };
    });
    await run(activities, async () => {
      const handle = await env.client.workflow.start(runEmbeddingBatch, {
        taskQueue,
        workflowId: "cancel",
        args: [input],
      });
      await started;
      try {
        await handle.cancel();
      } finally {
        events.emit("release");
      }
      await expect(handle.result()).rejects.toThrow(/cancel/i);
      expect(repo.beginAttempt).toHaveBeenCalledTimes(1);
      expect(repo.exhaustAttempts).not.toHaveBeenCalled();
      expect(repo.batchOutcome).not.toHaveBeenCalled();
    });
  }, 60000);

  it("bounds queue timeouts without using another dispatch ID", async () => {
    const { repo, activities } = fixture();
    await run(activities, async () => {
      await expect(
        env.client.workflow.execute(runEmbeddingBatch, {
          taskQueue,
          workflowId: "no-worker",
          args: [interactive],
        }),
      ).rejects.toThrow(/workflow execution failed/i);
      const id = repo.beginAttempt.mock.calls[0]?.[1];
      expect(repo.beginAttempt.mock.calls).toEqual(
        Array(5).fill([interactive.items, id, 600]),
      );
      expect(repo.exhaustAttempts).toHaveBeenCalledWith(
        interactive.items,
        id,
        "dispatch_failed",
      );
    });
  }, 60000);

  it("rejects invalid batches before spending attempts and skips an empty dispatch", async () => {
    const { repo, activities } = fixture();
    await run(activities, async () => {
      const invalid = [
        { ...input, items: [] },
        {
          ...input,
          items: Array.from({ length: 501 }, (_, i) => ({
            assetId: i + 1,
            generation: 1,
          })),
        },
        { ...input, items: [...items, ...items] },
        { ...input, lane: "interactive" as const },
        { ...input, profileId: 0 },
      ];
      for (const [i, batch] of invalid.entries()) {
        await expect(
          env.client.workflow.execute(runEmbeddingBatch, {
            taskQueue,
            workflowId: `invalid-${i}`,
            args: [batch],
          }),
        ).rejects.toThrow(/workflow execution failed/i);
      }
      expect(repo.beginAttempt).not.toHaveBeenCalled();
      repo.beginAttempt.mockResolvedValue({ included: [], excluded: [] });
      expect(
        await env.client.workflow.execute(runEmbeddingBatch, {
          taskQueue,
          workflowId: "empty",
          args: [input],
        }),
      ).toHaveLength(2);
      expect(repo.exhaustAttempts).not.toHaveBeenCalled();
    });
  }, 60000);
});
