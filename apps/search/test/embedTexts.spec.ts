import path from "node:path";
import {
  MockActivityEnvironment,
  TestWorkflowEnvironment,
} from "@temporalio/testing";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createEmbedTexts } from "../src/app/activities/embed-texts";
import { embedProductTexts } from "../src/workflows";

function fixture(count: number) {
  const saved = new Set<number>();
  const repository = {
    pendingTexts: vi.fn(
      async (_profile: number, afterId: number, limit: number) =>
        Array.from({ length: count }, (_, i) => ({
          productId: i + 1,
          text: `Product ${i + 1}`,
          textHash: `hash-${i + 1}`,
        }))
          .filter(({ productId }) => productId > afterId)
          .filter(({ productId }) => !saved.has(productId))
          .slice(0, limit),
    ),
    writeTextEmbedding: vi.fn(async ({ productId }: { productId: number }) => {
      saved.add(productId);
    }),
  };
  const embedder = {
    profileId: vi.fn(async () => 7),
    text: vi.fn(async (_text: string, _signal: AbortSignal) => ({
      embedding: [1],
      profileId: 7,
    })),
  };
  const run = (afterId = 0) =>
    new MockActivityEnvironment().run(
      createEmbedTexts({ repository, embedder }),
      afterId,
    );
  return { saved, repository, embedder, run };
}

describe("embedTexts", () => {
  it("embeds a page and says where to go on", async () => {
    const f = fixture(130);
    expect(await f.run()).toBe(100);
    expect(await f.run(100)).toBeNull();
    expect(f.saved.size).toBe(130);
    expect(f.repository.writeTextEmbedding).toHaveBeenCalledWith(
      { productId: 1, text: "Product 1", textHash: "hash-1" },
      7,
      [1],
    );
  });

  it("isn't held back by a text that always fails", async () => {
    const f = fixture(4);
    f.embedder.text.mockImplementation(async (text) => {
      if (text === "Product 2") throw new Error("embed-text answered 400");
      return { embedding: [1], profileId: 7 };
    });
    expect(await f.run()).toBeNull();
    expect([...f.saved]).toEqual([1, 3, 4]);
  });

  it("fails when nothing works, for a retry", async () => {
    const f = fixture(3);
    f.embedder.text.mockRejectedValue(new Error("embed-text answered 503"));
    await expect(f.run()).rejects.toThrow("503");
    expect(f.saved.size).toBe(0);
  });

  it("does nothing while semantic search is off", async () => {
    const { repository } = fixture(1);
    const run = new MockActivityEnvironment().run(
      createEmbedTexts({ repository }),
      0,
    );
    expect(await run).toBeNull();
    expect(repository.pendingTexts).not.toHaveBeenCalled();
  });
});

describe("embedProductTexts", () => {
  let env: TestWorkflowEnvironment;
  beforeAll(async () => {
    Runtime.install({ logger: new DefaultLogger("ERROR") });
    env = await TestWorkflowEnvironment.createTimeSkipping();
  }, 180000);
  afterAll(async () => {
    await env?.teardown();
  });

  it("walks every page across runs", async () => {
    const embedTexts = vi.fn(async (afterId: number) =>
      afterId < 101 ? afterId + 1 : null,
    );
    const taskQueue = "embed-texts";
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowsPath: path.join(__dirname, "../src/workflows/index.ts"),
      activities: { embedTexts },
    });
    await worker.runUntil(
      env.client.workflow.execute(embedProductTexts, {
        taskQueue,
        workflowId: "embed-texts",
      }),
    );
    expect(embedTexts.mock.calls.map(([afterId]) => afterId)).toEqual(
      Array.from({ length: 102 }, (_, i) => i),
    );
  }, 60000);
});
