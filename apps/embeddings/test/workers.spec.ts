import type { SearchRepositoryService } from "@projectx/db";
import type {
  BlobReader,
  Embedder,
  PriorityPermit,
} from "@projectx/embeddings";
import { NativeConnection, Worker } from "@temporalio/worker";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EmbedConfig } from "../src/config/embed.config";
import type { ProfileService } from "../src/embedder/profile.service";
import { WorkersService } from "../src/image/workers.service";

function fakeWorker() {
  const run = Promise.withResolvers<void>();
  let state = "RUNNING";
  return {
    run: () => run.promise,
    getState: () => state,
    shutdown: vi.fn(() => {
      state = "STOPPED";
      run.resolve();
    }),
    fail(error: Error) {
      state = "FAILED";
      run.reject(error);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(bulkWindow?: string) {
  const connection = { close: vi.fn(async () => {}) };
  const interactive = fakeWorker();
  const bulk = fakeWorker();
  vi.spyOn(NativeConnection, "connect").mockResolvedValue(
    connection as unknown as NativeConnection,
  );
  vi.spyOn(Worker, "create")
    .mockResolvedValueOnce(interactive as unknown as Worker)
    .mockResolvedValueOnce(bulk as unknown as Worker);
  const service = new WorkersService(
    {
      temporal: {
        connection: { address: "localhost:7233", tls: true, apiKey: "key" },
        namespace: "default",
      },
      bulkWindow,
    } as EmbedConfig,
    {} as Embedder,
    {} as PriorityPermit,
    {} as BlobReader,
    { profileId: 7 } as ProfileService,
    {} as SearchRepositoryService,
  );
  const died = vi.fn();
  void service.died.then(died);
  await service.onApplicationBootstrap();
  return { service, connection, interactive, bulk, died };
}

describe("WorkersService", () => {
  it("reports a dead worker and still drains the other one", async () => {
    const { service, connection, interactive, bulk, died } = await setup();
    expect(service.healthy()).toBe(true);
    expect(NativeConnection.connect).toHaveBeenCalledWith({
      address: "localhost:7233",
      tls: true,
      apiKey: "key",
    });
    bulk.fail(new Error("poller died"));
    await service.died;
    expect(died).toHaveBeenCalledOnce();
    expect(service.healthy()).toBe(false);

    await service.beforeApplicationShutdown();
    expect(interactive.shutdown).toHaveBeenCalledOnce();
    expect(connection.close).toHaveBeenCalledOnce();
  });

  it("starts the bulk worker again after a failed start at its window", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-25T00:59:30Z") });
    const { service } = await setup("01:00-03:00");
    expect(service.status().bulk.status).toBe("PAUSED");
    vi.mocked(Worker.create)
      .mockReset()
      .mockRejectedValueOnce(new Error("Temporal is away"))
      .mockResolvedValueOnce(fakeWorker() as unknown as Worker);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.status().bulk).toEqual({
      status: "STOPPED",
      error: "Error: Temporal is away",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.status().bulk).toEqual({ status: "RUNNING" });
    await service.beforeApplicationShutdown();
  });

  it("does not report a normal shutdown as a death", async () => {
    const { service, connection, died } = await setup();
    await service.beforeApplicationShutdown();
    expect(connection.close).toHaveBeenCalledOnce();
    expect(died).not.toHaveBeenCalled();
  });
});
