import path from "node:path";
import {
  MockActivityEnvironment,
  TestWorkflowEnvironment,
} from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSweepPage } from "../src/app/activities/sweep-page";
import { sweepOrphans } from "../src/workflows";

const HOUR = 60 * 60 * 1000;

function fixture(ages: Record<string, number>) {
  const store = {
    listPublished: vi.fn(async (_after: string | null) => ({
      objects: Object.entries(ages).map(([key, hours]) => ({
        key,
        modifiedAt: new Date(Date.now() - hours * HOUR),
      })),
      next: null,
    })),
    deletePublished: vi.fn(async (_key: string) => {}),
  };
  const repository = {
    unreferencedObjects: vi.fn(async (keys: readonly string[]) => [...keys]),
  };
  const run = () =>
    new MockActivityEnvironment().run(
      createSweepPage({ repository, store }),
      null,
    );
  return { store, repository, run };
}
const deletedKeys = ({ store }: ReturnType<typeof fixture>) =>
  store.deletePublished.mock.calls.map(([key]) => key);

describe("sweepPage", () => {
  it("only deletes objects older than a day without a reference", async () => {
    const f = fixture({ recent: 23.9, orphan: 24.1, used: 48 });
    f.repository.unreferencedObjects.mockImplementation(async (keys) =>
      keys.filter((key) => key !== "used"),
    );
    await expect(f.run()).resolves.toEqual({ next: null, deleted: 1 });
    expect(f.repository.unreferencedObjects).toHaveBeenNthCalledWith(1, [
      "orphan",
      "used",
    ]);
    expect(deletedKeys(f)).toEqual(["orphan"]);
  });

  it("reads the reference again right before each deletion", async () => {
    const f = fixture({ first: 48, second: 48 });
    f.repository.unreferencedObjects
      .mockResolvedValueOnce(["first", "second"])
      .mockResolvedValueOnce(["first"])
      .mockResolvedValueOnce([]);
    await expect(f.run()).resolves.toEqual({ next: null, deleted: 1 });
    expect(deletedKeys(f)).toEqual(["first"]);
  });

  it("deletes nothing when the database doesn't answer", async () => {
    const f = fixture({ first: 48 });
    f.repository.unreferencedObjects.mockRejectedValue(new Error("down"));
    await expect(f.run()).rejects.toThrow("down");
    expect(deletedKeys(f)).toEqual([]);
  });
});

describe("sweepOrphans", () => {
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

  it("walks every page across runs, retries one and replays", async () => {
    let page = 0;
    const sweepPage = vi.fn(async (_after: string | null) => {
      if (++page === 2) throw new Error("storage unavailable");
      return { next: page <= 101 ? `key-${page}` : null, deleted: 1 };
    });
    const taskQueue = "sweep";
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities: { sweepPage },
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(sweepOrphans, {
        taskQueue,
        workflowId: "sweep",
      });
      expect(await handle.result()).toBe(101);
      expect(sweepPage.mock.calls.slice(0, 4)).toEqual([
        [null],
        ["key-1"],
        ["key-1"],
        ["key-3"],
      ]);
      await Worker.runReplayHistory(
        { workflowBundle },
        await handle.fetchHistory(),
      );
    });
  }, 60000);
});
