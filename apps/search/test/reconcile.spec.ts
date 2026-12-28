import { createHash } from "node:crypto";
import path from "node:path";
import { NestFactory } from "@nestjs/core";
import {
  SearchRepositoryService,
  ThumbnailReconciliationService,
} from "@projectx/db";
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
import {
  ActivitiesService,
  THUMBNAIL_SOURCE,
} from "../src/app/activities/activities.service";
import type { ThumbnailSource } from "../src/app/activities/refresh-thumbnail";
import {
  RECONCILIATION_ID,
  reconcileProductAssets,
  requestFullScan,
  requestReconciliation,
} from "../src/workflows";
import { PNG } from "./images";

const window = {
  watermark: null,
  upper: "2026-11-22T10:00:00.123Z",
  full: false,
};
const cursor = (productId: number) => ({
  productId,
  updatedAt: "2026-11-22T09:00:00.123Z",
});
const page = { items: [cursor(1)], next: null };
const url = "https://example.com/image.jpg";
function fixture(source?: ThumbnailSource) {
  const scans = {
    openWindow: vi.fn(async (full: boolean) => ({ ...window, full })),
    page: vi.fn().mockResolvedValue(page),
    current: vi.fn().mockResolvedValue({ imageUrl: url, linkedUrl: null }),
    finishPage: vi.fn().mockResolvedValue(undefined),
  };
  const assets = {
    publishObject: vi
      .fn()
      .mockResolvedValue({ ok: true, value: { generation: 5 } }),
    attachThumbnail: vi.fn().mockResolvedValue({ ok: true }),
    detachThumbnail: vi.fn().mockResolvedValue({ ok: true }),
    admitAsset: vi.fn().mockResolvedValue({
      kind: "admitted",
      assetId: 17,
      generation: 4,
      reused: true,
    }),
  };
  const service = new ActivitiesService(
    scans as unknown as ThumbnailReconciliationService,
    assets as unknown as SearchRepositoryService,
    source,
  );
  const activities = {
    openThumbnailWindow: service.openThumbnailWindow.bind(service),
    reconcileThumbnailPage: service.reconcileThumbnailPage.bind(service),
  };
  return { scans, assets, activities };
}

describe("refreshing a live thumbnail", () => {
  const key = "staging/95bd7c47-fb2f-4eb0-941e-5232b21d32d7";
  const digest = createHash("sha256").update(PNG).digest("hex");
  const live = {
    imageUrl: url,
    linkedUrl: url,
    assetId: 17,
    generation: 4,
    sha256: "a".repeat(64),
  };

  function setup() {
    const download = vi.fn().mockResolvedValue(PNG);
    const store = {
      stage: vi.fn().mockResolvedValue(key),
      discard: vi.fn().mockResolvedValue(undefined),
    };
    const { scans, assets, activities } = fixture({ download, store });
    scans.current.mockResolvedValue(live);
    const signalWithStart = vi.fn().mockResolvedValue({});
    const client = {
      workflow: { signalWithStart },
      withAbortSignal: (_signal: AbortSignal, fn: () => Promise<unknown>) =>
        fn(),
    };
    const env = new MockActivityEnvironment(
      {},
      {
        client: client as unknown as import("@temporalio/client").Client,
        logger: new DefaultLogger("WARN", () => {}),
      },
    );
    const scan = (full = true) =>
      env.run(activities.reconcileThumbnailPage, { ...window, full }, null);
    return { download, store, scans, assets, signalWithStart, scan, env };
  }

  it.each([
    false,
    true,
  ])("resolves Nest activities with source registered = %s", async (enabled) => {
    const { scans, assets, env, download, store } = setup();
    scans.current.mockResolvedValue({ ...live, sha256: digest });
    const source = { provide: THUMBNAIL_SOURCE, useValue: { download, store } };
    const context = await NestFactory.createApplicationContext(
      {
        module: class TestActivitiesModule {},
        providers: [
          ActivitiesService,
          { provide: ThumbnailReconciliationService, useValue: scans },
          { provide: SearchRepositoryService, useValue: assets },
          ...(enabled ? [source] : []),
        ],
      },
      { abortOnError: false, logger: false },
    );
    try {
      const service = context.get(ActivitiesService);
      await env.run(() =>
        service.reconcileThumbnailPage({ ...window, full: true }, null),
      );
      expect(download).toHaveBeenCalledTimes(enabled ? 1 : 0);
    } finally {
      await context.close();
    }
  });

  it("leaves minute scans and unfinished assets alone and skips identical bytes", async () => {
    const { scan, scans, download, store, assets, signalWithStart } = setup();
    await scan(false);
    scans.current.mockResolvedValueOnce({ ...live, sha256: null });
    await scan();
    expect(download).not.toHaveBeenCalled();
    scans.current.mockResolvedValueOnce({ ...live, sha256: digest });
    await scan();
    expect(download).toHaveBeenCalledOnce();
    expect(store.stage).not.toHaveBeenCalled();
    expect(assets.publishObject).not.toHaveBeenCalled();
    expect(signalWithStart).not.toHaveBeenCalled();
  });

  it("reserves changed bytes before requesting bulk ingestion at the new generation", async () => {
    const { scan, scans, store, assets, signalWithStart } = setup();
    await scan();
    expect(scans.page).toHaveBeenCalledWith({ ...window, full: true }, null, 4);
    expect(store.stage).toHaveBeenCalledWith(PNG, expect.any(AbortSignal));
    expect(assets.publishObject).toHaveBeenCalledWith(
      { assetId: 17, generation: 4 },
      expect.objectContaining({ sha256: digest, ext: "png" }),
      key,
      { productId: 1, sourceImageUrl: url },
    );
    expect(signalWithStart).toHaveBeenCalledWith("ingestAsset", {
      workflowId: "ingest-17",
      taskQueue: "search",
      signal: "requestGeneration",
      signalArgs: [5],
      args: [{ assetId: 17, generation: 5, lane: "bulk" }],
    });
    expect(store.discard).not.toHaveBeenCalled();
    expect(assets.admitAsset).not.toHaveBeenCalled();
  });

  it.each([
    "stale",
    "url_changed",
    "deleted",
  ])("discards a lost race (%s) without sending a signal", async (reason) => {
    const { scan, store, assets, signalWithStart } = setup();
    assets.publishObject.mockResolvedValueOnce({ ok: false, reason });
    await scan();
    expect(signalWithStart).not.toHaveBeenCalled();
    expect(store.discard).toHaveBeenCalledWith(key, expect.any(AbortSignal));
  });

  it("leaves bad bytes and network failures out of the index", async () => {
    const { scan, store, assets, signalWithStart, download } = setup();
    download
      .mockResolvedValueOnce(Buffer.from("bad"))
      .mockRejectedValueOnce(new Error("timeout"));
    await scan();
    await scan();
    expect(store.stage).not.toHaveBeenCalled();
    expect(assets.publishObject).not.toHaveBeenCalled();
    expect(signalWithStart).not.toHaveBeenCalled();
  });

  it("stops before staging if the scan is cancelled during a download", async () => {
    const { scan, env, download, store, assets } = setup();
    download.mockImplementationOnce(async () => {
      env.cancel();
      return PNG;
    });
    await expect(scan()).rejects.toThrow();
    expect(store.stage).not.toHaveBeenCalled();
    expect(assets.publishObject).not.toHaveBeenCalled();
  });

  it("leaves an ambiguous publication for repair and the staging lifecycle", async () => {
    const { scan, store, assets, signalWithStart } = setup();
    assets.publishObject.mockRejectedValueOnce(
      new Error("lost commit response"),
    );
    await scan();
    expect(store.discard).not.toHaveBeenCalled();
    expect(signalWithStart).not.toHaveBeenCalled();
  });
});

describe("thumbnail activity", () => {
  it("checks live URLs, preserves suppression and checkpoints only unresolved IDs", async () => {
    const { scans, assets, activities } = fixture();
    const batch = {
      items: Array.from({ length: 9 }, (_, i) => cursor(i + 1)),
      next: cursor(9),
    };
    scans.page.mockResolvedValue(batch);
    scans.current
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ imageUrl: url, linkedUrl: url })
      .mockResolvedValueOnce({ imageUrl: null, linkedUrl: url })
      .mockRejectedValueOnce(new Error("transient read failure"));
    assets.admitAsset
      .mockResolvedValueOnce({ kind: "suppressed" })
      .mockResolvedValueOnce({ kind: "terminal" });
    assets.attachThumbnail
      .mockResolvedValueOnce({ ok: false, reason: "url_changed" })
      .mockResolvedValueOnce({ ok: false, reason: "stale" });
    const logger = new DefaultLogger("WARN", () => {});
    const warn = vi.spyOn(logger, "warn");
    const result = await new MockActivityEnvironment({}, { logger }).run(
      activities.reconcileThumbnailPage,
      window,
      null,
    );
    expect(result).toEqual({
      next: batch.next,
      counts: {
        unchanged: 2,
        detached: 1,
        retry: 3,
        suppressed: 1,
        terminal: 1,
        attached: 1,
      },
    });
    expect(assets.detachThumbnail).toHaveBeenCalledWith(3);
    expect(assets.attachThumbnail).toHaveBeenLastCalledWith(
      9,
      { assetId: 17, generation: 4 },
      url,
    );
    expect(scans.finishPage).toHaveBeenCalledWith(window, batch, [4, 7, 8]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Thumbnail reconciliation failed",
      expect.objectContaining({ productId: 4, operation: "current" }),
    );
    expect(JSON.stringify(result)).not.toContain(url);
  });

  it("logs the failed operation without leaking the thumbnail URL or changing retries", async () => {
    const { scans, assets, activities } = fixture();
    const logger = new DefaultLogger("WARN", () => {});
    const warn = vi.spyOn(logger, "warn");
    const environment = new MockActivityEnvironment({}, { logger });
    assets.attachThumbnail.mockRejectedValueOnce(
      Object.assign(new Error(`Cannot attach ${url}?token=private`), {
        code: "ECONNRESET",
      }),
    );

    const result = await environment.run(
      activities.reconcileThumbnailPage,
      window,
      null,
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "Thumbnail reconciliation failed",
      expect.objectContaining({
        productId: 1,
        operation: "attachThumbnail",
        errorType: "Error",
        errorCode: "ECONNRESET",
      }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(url);
    expect(result).toMatchObject({ counts: { retry: 1 } });
    expect(scans.finishPage).toHaveBeenCalledWith(window, page, [1]);
  });

  it("propagates cancellation without committing a partial page", async () => {
    const { scans, activities } = fixture();
    const logger = new DefaultLogger("WARN", () => {});
    const warn = vi.spyOn(logger, "warn");
    const environment = new MockActivityEnvironment({}, { logger });
    scans.current.mockImplementation(async () => {
      environment.cancel();
      throw new Error("cancelled");
    });
    await expect(
      environment.run(activities.reconcileThumbnailPage, window, null),
    ).rejects.toThrow();
    expect(scans.finishPage).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("reconcileProductAssets", () => {
  let env: TestWorkflowEnvironment;
  let workflowBundle: { code: string };
  const logger = new DefaultLogger("ERROR");
  beforeAll(async () => {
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

  it("retries the checkpoint, signals a new asset once and replays the history", async () => {
    const { scans, assets, activities } = fixture();
    const taskQueue = "reconcile-retry";
    scans.finishPage.mockRejectedValueOnce(new Error("checkpoint failed"));
    assets.admitAsset.mockResolvedValueOnce({
      kind: "admitted",
      assetId: 17,
      generation: 4,
      reused: false,
    });
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(reconcileProductAssets, {
        taskQueue,
        workflowId: "retry-page",
        args: [{}],
      });
      expect(await handle.result()).toMatchObject({ attached: 1, retry: 0 });
      expect(scans.finishPage).toHaveBeenCalledTimes(2);
      expect(scans.openWindow).toHaveBeenCalledTimes(1);
      expect(assets.admitAsset.mock.calls[0]).toEqual(
        assets.admitAsset.mock.calls[1],
      );
      const ingest = env.client.workflow.getHandle("ingest-17");
      const state = await ingest.describe();
      expect(state.type).toBe("ingestAsset");
      expect(state.taskQueue).toBe("search");
      const events = (await ingest.fetchHistory()).events ?? [];
      expect(
        events.filter(
          (e) =>
            e.workflowExecutionSignaledEventAttributes?.signalName ===
            "requestGeneration",
        ),
      ).toHaveLength(1);
      const input =
        events[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0]
          ?.data;
      expect(JSON.parse(Buffer.from(input ?? []).toString("utf8"))).toEqual({
        assetId: 17,
        generation: 4,
        lane: "bulk",
      });
      await ingest.terminate();
      const history = await handle.fetchHistory();
      for (const event of history.events ?? []) {
        const payloads = [
          ...(event.activityTaskScheduledEventAttributes?.input?.payloads ??
            []),
          ...(event.activityTaskCompletedEventAttributes?.result?.payloads ??
            []),
        ];
        for (const payload of payloads) {
          expect(
            Buffer.from(payload.data ?? []).toString("utf8"),
          ).not.toContain(url);
        }
      }
      await Worker.runReplayHistory({ workflowBundle }, history);
    });
  }, 60000);

  it("fails the run after repeated checkpoint failures without advancing to the next page", async () => {
    const { scans, activities } = fixture();
    const taskQueue = "reconcile-checkpoint";
    scans.page.mockResolvedValue({ ...page, next: cursor(1) });
    scans.finishPage.mockRejectedValue(new Error("database unavailable"));
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(async () => {
      await expect(
        env.client.workflow.execute(reconcileProductAssets, {
          taskQueue,
          workflowId: "blocked-checkpoint",
          args: [{}],
        }),
      ).rejects.toThrow(/workflow execution failed/i);
      expect(scans.finishPage).toHaveBeenCalledTimes(3);
      expect(scans.page.mock.calls).toEqual([
        [window, null],
        [window, null],
        [window, null],
      ]);
    });
  }, 60000);

  it("retains a pending full scan through continue-as-new and consumes pages in order", async () => {
    const { scans, activities } = fixture();
    const taskQueue = "reconcile-full";
    scans.page.mockImplementation(
      async (w: typeof window, after: ReturnType<typeof cursor> | null) => {
        const id = (after?.productId ?? 0) + 1;
        return {
          items: [cursor(id)],
          next: !w.full && id < 101 ? cursor(id) : null,
        };
      },
    );
    scans.current.mockResolvedValue(null);
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.signalWithStart(
        reconcileProductAssets,
        {
          taskQueue,
          workflowId: "full-request",
          args: [{}],
          signal: requestFullScan,
          signalArgs: [],
        },
      );
      expect(await handle.result()).toMatchObject({ unchanged: 1 });
      expect(scans.openWindow.mock.calls).toEqual([[false], [true]]);
      expect(scans.page).toHaveBeenNthCalledWith(101, window, cursor(100));
      expect(scans.page).toHaveBeenLastCalledWith(
        { ...window, full: true },
        null,
      );
      expect(scans.finishPage).toHaveBeenCalledTimes(102);
    });
  }, 60000);

  it("keeps a full request when the scan it was signalled to fails", async () => {
    const { scans, activities } = fixture();
    const taskQueue = "reconcile-failed-full";
    scans.current.mockResolvedValue(null);
    scans.openWindow.mockImplementation(async (full) => {
      if (!full) throw new Error("embedding service unavailable");
      return { ...window, full };
    });
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.signalWithStart(
        reconcileProductAssets,
        {
          taskQueue,
          workflowId: "failed-full-request",
          args: [{ full: false }],
          signal: requestFullScan,
          signalArgs: [],
          retry: { initialInterval: "1m", maximumAttempts: 60 },
        },
      );
      expect(await handle.result()).toMatchObject({ unchanged: 1 });
      expect(scans.openWindow.mock.calls).toEqual([
        [false],
        [false],
        [false],
        [true],
      ]);
      const [started] =
        (
          await env.client.workflow
            .getHandle("failed-full-request")
            .fetchHistory()
        ).events ?? [];
      // The full scan is retried like the scan it replaces
      expect(
        started?.workflowExecutionStartedEventAttributes?.retryPolicy,
      ).toMatchObject({ maximumAttempts: 60 });
    });
  }, 60000);

  it("keeps one scan, hands it a full request and starts one when it is idle", async () => {
    const { scans, activities } = fixture();
    const taskQueue = "reconcile-ticks";
    const first = Promise.withResolvers<void>();
    scans.current.mockResolvedValue(null);
    scans.page.mockImplementationOnce(async () => {
      await first.promise;
      return page;
    });
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue,
      workflowBundle,
      activities,
    });
    await worker.runUntil(async () => {
      const tick = async (workflowId: string, full: boolean) => {
        const handle = await env.client.workflow.start(requestReconciliation, {
          taskQueue,
          workflowId,
          args: [{ full }],
        });
        await handle.result();
        await Worker.runReplayHistory(
          { workflowBundle },
          await handle.fetchHistory(),
          workflowId,
        );
      };
      const scan = env.client.workflow.getHandle(RECONCILIATION_ID);
      await tick("tick-1", false);
      await vi.waitFor(() => expect(scans.page).toHaveBeenCalledTimes(1));
      await tick("tick-2", false);
      await tick("tick-3", true);
      await tick("tick-4", true);
      expect(scans.openWindow.mock.calls).toEqual([[false]]);
      // The test server can't skip the wait of a retry, so only check it is set
      const [started] = (await scan.fetchHistory()).events ?? [];
      expect(
        started?.workflowExecutionStartedEventAttributes?.retryPolicy,
      ).toMatchObject({ maximumAttempts: 60, backoffCoefficient: 1 });
      first.resolve();
      await scan.result();
      // Both full requests ended in one scan
      expect(scans.openWindow.mock.calls).toEqual([[false], [true]]);

      await tick("tick-5", true);
      await scan.result();
      expect(scans.openWindow.mock.calls).toEqual([[false], [true], [true]]);
    });
  }, 60000);
});
