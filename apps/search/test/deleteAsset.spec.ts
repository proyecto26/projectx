import path from "node:path";
import type {
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ActivitiesService } from "../src/app/activities/activities.service";
import { deleteAsset } from "../src/workflows";

describe("deleteAsset", () => {
  const fence = { assetId: 17, generation: 4 };
  const remove = vi.fn<SearchRepositoryService["deleteAsset"]>();
  const service = new ActivitiesService(
    {} as ThumbnailReconciliationService,
    { deleteAsset: remove } as unknown as SearchRepositoryService,
  );
  const taskQueue = "delete-asset";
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
  beforeEach(() => {
    remove.mockReset();
  });

  async function run(check: () => Promise<void>) {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities: { tombstoneAsset: service.tombstoneAsset.bind(service) },
    });
    await worker.runUntil(check);
  }

  it("keeps the original generation after a lost reply and replays the history", async () => {
    remove
      .mockRejectedValueOnce(new Error("lost commit response"))
      .mockResolvedValueOnce({ ok: false, reason: "deleted" });
    await run(async () => {
      const handle = await env.client.workflow.start(deleteAsset, {
        taskQueue,
        workflowId: "lost-response",
        args: [fence],
      });
      expect(await handle.result()).toBe("already_deleted");
      expect(remove.mock.calls).toEqual([[fence], [fence]]);
      await Worker.runReplayHistory(
        { workflowBundle },
        await handle.fetchHistory(),
      );
    });
  }, 60000);

  it("finishes stale, absent and successful requests without retrying", async () => {
    remove
      .mockResolvedValueOnce({ ok: false, reason: "stale" })
      .mockResolvedValueOnce({ ok: false, reason: "missing" })
      .mockResolvedValueOnce({ ok: true, value: { generation: 5 } });
    await run(async () => {
      for (const expected of ["stale", "missing", "deleted"]) {
        expect(
          await env.client.workflow.execute(deleteAsset, {
            taskQueue,
            workflowId: expected,
            args: [fence],
          }),
        ).toBe(expected);
        expect(remove).toHaveBeenCalledTimes(1);
        remove.mockClear();
      }
    });
  }, 60000);

  it("rejects an invalid fence before dispatch and bounds retries on database failures", async () => {
    remove.mockRejectedValue(new Error("unavailable"));
    await run(async () => {
      for (const generation of [-1, 4]) {
        await expect(
          env.client.workflow.execute(deleteAsset, {
            taskQueue,
            workflowId: `failed-${generation}`,
            args: [{ ...fence, generation }],
          }),
        ).rejects.toThrow(/workflow execution failed/i);
        expect(remove).toHaveBeenCalledTimes(generation < 0 ? 0 : 3);
      }
    });
  }, 60000);
});
