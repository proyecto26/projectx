import type { PrismaService } from "@projectx/db";
import { NativeConnection, Worker } from "@temporalio/worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexingWorkerService } from "../src/app/indexing/indexing-worker.service";
import { ensureSchedules } from "../src/app/indexing/schedules";

vi.mock("@temporalio/worker", () => ({
  NativeConnection: { connect: vi.fn() },
  Worker: { create: vi.fn() },
}));
// Node's own version ignores the fake timers
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number, _value: unknown, options: { signal: AbortSignal }) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      options.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(options.signal.reason);
      });
    }),
}));
vi.mock("../src/app/indexing/schedules", () => ({ ensureSchedules: vi.fn() }));

/** A worker that runs until it's shut down or killed */
function fakeWorker() {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let state = "INITIALIZED";
  return {
    getState: () => state,
    run: vi.fn(() => {
      state = "RUNNING";
      return promise;
    }),
    shutdown: vi.fn(() => {
      state = "STOPPED";
      resolve();
    }),
    die: () => {
      state = "FAILED";
      reject(new Error("poll failed"));
    },
  };
}

function setup() {
  const findProfiles = vi.fn(async () => [{ id: 7 }]);
  const describeNamespace = vi.fn(async () => ({}));
  const connection = {
    close: vi.fn(async () => {}),
    withDeadline: (_deadline: number, call: () => Promise<unknown>) => call(),
    workflowService: { describeNamespace },
  };
  const worker = fakeWorker();
  vi.mocked(NativeConnection.connect).mockResolvedValue(
    connection as unknown as NativeConnection,
  );
  vi.mocked(Worker.create).mockResolvedValue(worker as unknown as Worker);
  const service = new IndexingWorkerService({
    $transaction: (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $executeRawUnsafe: async () => 0,
        embeddingProfile: { findMany: findProfiles },
      }),
  } as unknown as PrismaService);
  return {
    service,
    worker,
    connection,
    describeNamespace,
    findProfiles,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
  vi.stubEnv("TEMPORAL_HOST", "localhost:7233");
  vi.stubEnv("SEARCH_PROFILE_ID", "");
  vi.stubEnv("EMBED_IMAGE_URL", "http://embed-image:8086");
  vi.stubEnv("SEARCH_ORIGIN_HOSTS", "huggingface.co");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ profileId: 7 })),
  );
  vi.stubEnv("S3_BUCKET", "assets");
  vi.stubEnv("S3_REGION", "us-east-1");
  vi.stubEnv("S3_ACCESS_KEY_ID", "");
  vi.stubEnv("S3_SECRET_ACCESS_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("indexing worker", () => {
  it("stays off, with a reason, when its settings are missing", async () => {
    vi.stubEnv("EMBED_IMAGE_URL", "");
    const { service } = setup();
    service.onApplicationBootstrap();
    expect(service.status).toEqual({
      status: "not_configured",
      reason: "Missing EMBED_IMAGE_URL",
    });
    await service.beforeApplicationShutdown();
    expect(NativeConnection.connect).not.toHaveBeenCalled();
  });

  it("reports a bad origin wildcard instead of retrying", async () => {
    vi.stubEnv("SEARCH_ORIGIN_HOSTS", "huggingface.co,*.co");
    const { service, findProfiles } = setup();
    service.onApplicationBootstrap();
    expect(service.status).toEqual({
      status: "not_configured",
      reason: "Invalid origin host wildcard: *.co",
    });
    await service.beforeApplicationShutdown();
    expect(findProfiles).not.toHaveBeenCalled();
  });

  it("polls nothing until the profile is registered, then drains on shutdown", async () => {
    const { service, worker, connection, findProfiles } = setup();
    findProfiles.mockResolvedValueOnce([]);
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(findProfiles).toHaveBeenCalled());
    expect(service.status).toEqual({
      status: "retrying",
      reason: "profile_unavailable",
    });
    expect(NativeConnection.connect).not.toHaveBeenCalled();

    await service.beforeApplicationShutdown();
    expect(service.status.status).toBe("stopped");
    expect(worker.run).not.toHaveBeenCalled();
    expect(connection.close).not.toHaveBeenCalled();
  });

  it("polls nothing while the embedding worker runs another profile", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ profileId: 8 }));
    const { service } = setup();
    service.onApplicationBootstrap();
    await vi.waitFor(() =>
      expect(service.status).toEqual({
        status: "retrying",
        reason: "profile_mismatch",
      }),
    );
    expect(NativeConnection.connect).not.toHaveBeenCalled();
    await service.beforeApplicationShutdown();
  });

  it("puts the schedules back every minute and reports when it can't", async () => {
    vi.mocked(ensureSchedules).mockRejectedValueOnce(new Error("unavailable"));
    const { service } = setup();
    service.onApplicationBootstrap();
    await vi.waitFor(() =>
      expect(service.status).toEqual({
        status: "running",
        reason: "schedules_unavailable",
      }),
    );
    // Existing schedules are updated until that works once
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.status).toEqual({ status: "running" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      vi.mocked(ensureSchedules).mock.calls.map((call) => call.slice(1, 3)),
    ).toEqual([
      [7, true],
      [7, true],
      [7, false],
    ]);
    await service.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ensureSchedules).toHaveBeenCalledTimes(3);
  });

  it("closes the connection of a worker that couldn't start", async () => {
    const { service, connection } = setup();
    vi.mocked(Worker.create).mockRejectedValue(new Error("no namespace"));
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(connection.close).toHaveBeenCalledOnce());
    expect(service.status).toEqual({
      status: "retrying",
      reason: "temporal_unavailable",
    });
    await service.beforeApplicationShutdown();
  });

  it("creates no worker while its namespace is unavailable", async () => {
    const { service, connection, describeNamespace } = setup();
    describeNamespace.mockRejectedValue(new Error("not found"));
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(connection.close).toHaveBeenCalledOnce());
    expect(Worker.create).not.toHaveBeenCalled();
    await service.beforeApplicationShutdown();
  });

  it("goes no further when the shutdown arrives while it starts", async () => {
    const { service, connection, findProfiles, describeNamespace } = setup();
    const profile = Promise.withResolvers<{ id: number }[]>();
    findProfiles.mockReturnValueOnce(profile.promise);
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(findProfiles).toHaveBeenCalled());
    const stopped = service.beforeApplicationShutdown();
    profile.resolve([{ id: 7 }]);
    await stopped;
    expect(NativeConnection.connect).not.toHaveBeenCalled();
    expect(service.status.status).toBe("stopped");

    const later = setup();
    const namespace = Promise.withResolvers<object>();
    later.describeNamespace.mockReturnValueOnce(namespace.promise);
    later.service.onApplicationBootstrap();
    await vi.waitFor(() => expect(later.describeNamespace).toHaveBeenCalled());
    const closed = later.service.beforeApplicationShutdown();
    namespace.resolve({});
    await closed;
    expect(Worker.create).not.toHaveBeenCalled();
    expect(later.connection.close).toHaveBeenCalledOnce();
    expect(describeNamespace).not.toHaveBeenCalled();
    expect(connection.close).not.toHaveBeenCalled();
  });

  it("drains a running worker before the shutdown continues", async () => {
    const { service, worker, connection } = setup();
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(service.status.status).toBe("running"));
    await service.beforeApplicationShutdown();
    expect(worker.shutdown).toHaveBeenCalledOnce();
    expect(connection.close).toHaveBeenCalledOnce();
    expect(service.status.status).toBe("stopped");
  });

  it("leaves database connections for HTTP", async () => {
    const { service } = setup();
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(service.status.status).toBe("running"));
    expect(Worker.create).toHaveBeenCalledWith(
      expect.objectContaining({ maxConcurrentActivityTaskExecutions: 5 }),
    );
    await service.beforeApplicationShutdown();
  });

  it("doesn't hold the shutdown for a worker that never stops", async () => {
    const { service, worker } = setup();
    worker.shutdown.mockImplementation(() => {});
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(service.status.status).toBe("running"));
    const stopped = service.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(40_000);
    await stopped;
    expect(worker.shutdown).toHaveBeenCalledOnce();
  });

  it("reports a worker that died", async () => {
    const { service, worker } = setup();
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(service.status.status).toBe("running"));
    worker.die();
    await service.died;
    expect(service.status.status).toBe("failed");
    await service.beforeApplicationShutdown();
    expect(worker.shutdown).not.toHaveBeenCalled();
  });
});
