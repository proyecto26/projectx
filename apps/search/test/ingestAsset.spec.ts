import path from "node:path";
import type { Fence } from "@projectx/db";
import { ApplicationFailure } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ingestAsset,
  type Publication,
  repairAssets,
  requestGeneration,
} from "../src/workflows";

const fence = { assetId: 42, generation: 1 };
const taskQueue = "test-ingestion";

function fixture() {
  return {
    beginEmbedding: vi.fn(async (items: Fence[]) => items),
    stageAndHash: vi.fn(
      async (
        { generation }: Fence,
        _dispatchId: string,
      ): Promise<Publication> => ({ kind: "stored", generation, profileId: 7 }),
    ),
    exhaustEmbedding: vi.fn(async () => {}),
    embeddingOutcomes: vi.fn(async () => []),
    embedAssets: vi.fn(async () => ({ embedded: 1 })),
  };
}

describe("ingestAsset", () => {
  let env: TestWorkflowEnvironment;
  let workflowBundle: { code: string };
  beforeAll(async () => {
    const logger = new DefaultLogger("ERROR");
    Runtime.install({ logger });
    env = await TestWorkflowEnvironment.createTimeSkipping();
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: path.join(__dirname, "../src/workflows/index.ts"),
      logger,
    });
  }, 180000);
  afterAll(async () => {
    await env?.teardown();
  });

  async function run(
    { embedAssets, ...activities }: ReturnType<typeof fixture>,
    check: () => Promise<void>,
    lane = "interactive",
  ) {
    const connection = env.nativeConnection;
    const search = await Worker.create({
      connection,
      taskQueue,
      workflowBundle,
      activities,
    });
    const image = await Worker.create({
      connection,
      taskQueue: `embeddings-${lane}`,
      activities: { embedAssets },
    });
    await image.runUntil(() => search.runUntil(check));
  }

  it("pages past active ingestions and rechecks a deferred fence before publication", async () => {
    const activities = fixture();
    const repairPage = vi.fn(async (_profile: number, cursor: number) =>
      cursor === 0
        ? { items: [fence], next: 42 }
        : { items: [{ assetId: 43, generation: 1 }], next: null },
    );
    const beginRepair = vi.fn(async () => []);
    await run({ ...activities, ...{ repairPage, beginRepair } }, async () => {
      const active = await env.client.workflow.start(ingestAsset, {
        taskQueue: "paused",
        workflowId: "ingest-42",
        args: [fence],
      });
      try {
        await env.client.workflow.execute(repairAssets, {
          taskQueue,
          workflowId: "repair-pages",
          args: [{ profileId: 7 }],
        });
        expect(repairPage.mock.calls.map((call) => call.slice(0, 2))).toEqual([
          [7, 0],
          [7, 42],
        ]);
        expect(beginRepair).toHaveBeenCalledWith(
          { assetId: 43, generation: 1 },
          expect.any(String),
          7,
        );
        expect(activities.stageAndHash).not.toHaveBeenCalled();
      } finally {
        await active.terminate();
      }
    });
  });

  it("carries one dispatch through a lost response, replacement and interactive embedding, then replays", async () => {
    const a = fixture();
    const replacement = { ...fence, generation: 2 };
    a.stageAndHash
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce({ kind: "stored", generation: 2, profileId: 7 });
    await run(a, async () => {
      const workflowId = "ingest-42";
      const h = await env.client.workflow.signalWithStart(ingestAsset, {
        workflowId,
        taskQueue,
        args: [fence],
        signal: requestGeneration,
        signalArgs: [1],
      });
      await h.result();
      const id = a.stageAndHash.mock.calls[0]?.[1];
      expect(id).toMatch(/^ingest-42\/.+\/1$/);
      expect(a.stageAndHash.mock.calls).toEqual([
        [fence, id],
        [fence, id],
      ]);
      expect(a.beginEmbedding.mock.calls).toEqual([
        [[fence], id, 900],
        [[replacement], id, 600],
      ]);
      expect(a.embedAssets).toHaveBeenCalledWith({
        items: [replacement],
        profileId: 7,
        dispatchId: id,
      });
      expect(a.embeddingOutcomes).toHaveBeenCalledWith([replacement], 7);
      const history = await h.fetchHistory();
      const stage = history.events
        ?.map((e) => e.activityTaskScheduledEventAttributes)
        .find((e) => e?.activityType?.name === "stageAndHash");
      expect(Number(stage?.heartbeatTimeout?.seconds)).toBe(45);
      expect(Number(stage?.scheduleToCloseTimeout?.seconds)).toBe(900);
      await Worker.runReplayHistory({ workflowBundle }, history);
    });
  }, 60000);

  it("keeps reconciled work in the bulk queue, also in the run of a newer request", async () => {
    const workflowId = "bulk";
    const a = fixture();
    a.stageAndHash.mockImplementationOnce(async () => {
      await env.client.workflow
        .getHandle(workflowId)
        .signal(requestGeneration, 2);
      return { kind: "stored", generation: 1, profileId: 7 };
    });
    await run(
      a,
      async () => {
        const handle = await env.client.workflow.start(ingestAsset, {
          workflowId,
          taskQueue,
          args: [{ ...fence, lane: "bulk" }],
        });
        await handle.result();
        expect(a.embedAssets).toHaveBeenCalledOnce();
        expect(a.embedAssets).toHaveBeenCalledWith(
          expect.objectContaining({ items: [{ ...fence, generation: 2 }] }),
        );
        await Worker.runReplayHistory(
          { workflowBundle },
          await handle.fetchHistory(),
          workflowId,
        );
      },
      "bulk",
    );
  }, 60000);

  it("keeps the highest signal during publication and rechecks the fence in the new run", async () => {
    const workflowId = "coalesce";
    const a = fixture();
    a.stageAndHash.mockImplementationOnce(async () => {
      const h = env.client.workflow.getHandle(workflowId);
      for (const n of [4, 2, 4, 0, 2.5]) await h.signal(requestGeneration, n);
      return { kind: "stored", generation: 2, profileId: 7 };
    });
    await run(a, async () => {
      await env.client.workflow.execute(ingestAsset, {
        workflowId,
        taskQueue,
        args: [fence],
      });
      expect(
        a.stageAndHash.mock.calls.map(([item]) => item.generation),
      ).toEqual([1, 4]);
      expect(a.stageAndHash.mock.calls[0]?.[1]).not.toBe(
        a.stageAndHash.mock.calls[1]?.[1],
      );
      expect(a.embedAssets).toHaveBeenCalledTimes(1);
      expect(a.embedAssets).toHaveBeenCalledWith(
        expect.objectContaining({ items: [{ ...fence, generation: 4 }] }),
      );
    });
  }, 60000);

  it("carries a newer request across a failed embedding attempt without retrying the obsolete generation", async () => {
    const workflowId = "newer-during-inference";
    const a = fixture();
    a.embedAssets.mockImplementationOnce(async () => {
      await env.client.workflow
        .getHandle(workflowId)
        .signal(requestGeneration, 2);
      throw new Error("worker stopped");
    });
    await run(a, async () => {
      await env.client.workflow.execute(ingestAsset, {
        workflowId,
        taskQueue,
        args: [fence],
      });
      expect(
        a.stageAndHash.mock.calls.map(([item]) => item.generation),
      ).toEqual([1, 2]);
      expect(a.embedAssets).toHaveBeenCalledTimes(2);
      expect(a.exhaustEmbedding).not.toHaveBeenCalled();
      expect(a.embeddingOutcomes).toHaveBeenCalledTimes(1);
    });
  }, 60000);

  it("leaves cancelled publication for repair", async () => {
    const workflowId = "cancel-publication";
    const a = fixture();
    a.stageAndHash.mockImplementationOnce(async () => {
      await env.client.workflow.getHandle(workflowId).cancel();
      return { kind: "skipped" };
    });
    await run(a, async () => {
      await expect(
        env.client.workflow.execute(ingestAsset, {
          workflowId,
          taskQueue,
          args: [fence],
        }),
      ).rejects.toMatchObject({ cause: { name: "CancelledFailure" } });
      expect(a.stageAndHash).toHaveBeenCalledTimes(1);
      expect(a.exhaustEmbedding).not.toHaveBeenCalled();
      expect(a.embedAssets).not.toHaveBeenCalled();
    });
  }, 60000);

  it("skips excluded work and leaves recorded failures to repair", async () => {
    const a = fixture();
    a.beginEmbedding.mockResolvedValueOnce([]);
    a.stageAndHash.mockResolvedValueOnce({ kind: "failed" });
    await run(a, async () => {
      for (const workflowId of ["excluded", "failed"])
        await env.client.workflow.execute(ingestAsset, {
          workflowId,
          taskQueue,
          args: [fence],
        });
      expect(a.stageAndHash).toHaveBeenCalledTimes(1);
      expect(a.embedAssets).not.toHaveBeenCalled();
      expect(a.exhaustEmbedding).not.toHaveBeenCalled();
    });
  }, 60000);

  it("leaves a publication or a claim that an outage ended to repair", async () => {
    const a = fixture();
    a.stageAndHash.mockRejectedValue(new Error("unavailable"));
    const beginRepair = vi.fn(async () => {
      throw ApplicationFailure.nonRetryable("other", "ProfileMismatch");
    });
    await run({ ...a, ...{ beginRepair } }, async () => {
      for (const [workflowId, args] of [
        ["storage-down", fence],
        ["profile-changed", { ...fence, repairProfileId: 7 }],
      ] as const)
        await expect(
          env.client.workflow.execute(ingestAsset, {
            workflowId,
            taskQueue,
            args: [args],
          }),
        ).rejects.toThrow();
      expect(a.stageAndHash).toHaveBeenCalledTimes(3);
      expect(beginRepair).toHaveBeenCalledOnce();
    });
    expect(a.exhaustEmbedding).not.toHaveBeenCalled();
  }, 60000);

  it("rejects invalid fences and limits retries to the original dispatch", async () => {
    const a = fixture();
    a.stageAndHash.mockRejectedValue(new Error("unavailable"));
    await run(a, async () => {
      for (const generation of [-1, 1])
        await expect(
          env.client.workflow.execute(ingestAsset, {
            workflowId: `failure-${generation}`,
            taskQueue,
            args: [{ ...fence, generation }],
          }),
        ).rejects.toThrow();
      expect(a.beginEmbedding).toHaveBeenCalledTimes(1);
      expect(a.stageAndHash).toHaveBeenCalledTimes(3);
      expect(a.exhaustEmbedding).not.toHaveBeenCalled();
      expect(a.embedAssets).not.toHaveBeenCalled();
    });
  }, 60000);
});
