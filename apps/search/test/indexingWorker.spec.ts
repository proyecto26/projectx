import type { PrismaService } from "@projectx/db";
import { NativeConnection, Worker } from "@temporalio/worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexingWorkerService } from "../src/app/indexing/indexing-worker.service";

vi.mock("@temporalio/worker", () => ({
  NativeConnection: { connect: vi.fn() },
  Worker: { create: vi.fn() },
}));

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
  const findUniqueOrThrow = vi.fn(async () => ({ id: 7 }));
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
        embeddingProfile: { findUniqueOrThrow },
      }),
  } as unknown as PrismaService);
  return {
    service,
    worker,
    connection,
    describeNamespace,
    findUniqueOrThrow,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
  vi.stubEnv("TEMPORAL_HOST", "localhost:7233");
  vi.stubEnv("SEARCH_PROFILE_ID", "7");
  vi.stubEnv("S3_BUCKET", "assets");
  vi.stubEnv("S3_REGION", "us-east-1");
  vi.stubEnv("S3_ACCESS_KEY_ID", "");
  vi.stubEnv("S3_SECRET_ACCESS_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("indexing worker", () => {
  it("stays off, with a reason, when its settings are missing", async () => {
    vi.stubEnv("SEARCH_PROFILE_ID", "");
    const { service } = setup();
    service.onApplicationBootstrap();
    expect(service.status).toEqual({
      status: "not_configured",
      reason: "Missing SEARCH_PROFILE_ID",
    });
    await service.beforeApplicationShutdown();
    expect(NativeConnection.connect).not.toHaveBeenCalled();
  });

  it("reports a bad origin wildcard instead of retrying", async () => {
    vi.stubEnv("SEARCH_ORIGIN_HOSTS", "huggingface.co,*.co");
    const { service, findUniqueOrThrow } = setup();
    service.onApplicationBootstrap();
    expect(service.status).toEqual({
      status: "not_configured",
      reason: "Invalid origin host wildcard: *.co",
    });
    await service.beforeApplicationShutdown();
    expect(findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("polls nothing until the profile is registered, then drains on shutdown", async () => {
    const { service, worker, connection, findUniqueOrThrow } = setup();
    findUniqueOrThrow.mockRejectedValueOnce(new Error("not found"));
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(findUniqueOrThrow).toHaveBeenCalled());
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
    const { service, connection, findUniqueOrThrow, describeNamespace } =
      setup();
    const profile = Promise.withResolvers<{ id: number }>();
    findUniqueOrThrow.mockReturnValueOnce(profile.promise);
    service.onApplicationBootstrap();
    await vi.waitFor(() => expect(findUniqueOrThrow).toHaveBeenCalled());
    const stopped = service.beforeApplicationShutdown();
    profile.resolve({ id: 7 });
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
