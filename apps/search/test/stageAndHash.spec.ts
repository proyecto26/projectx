import {
  BlobReadError,
  StagedImageError,
} from "@projectx/embeddings/ingestion";
import { CancelledFailure } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, it, vi } from "vitest";
import { createStageAndHash } from "../src/app/activities/stage-and-hash";

function setup() {
  const env = new MockActivityEnvironment();
  const ingestionSource = vi.fn().mockResolvedValue({
    ok: true,
    value: { kind: "staged", stagingKey: "private-key" },
  });
  const inspect = vi.fn();
  const markFailed = vi.fn().mockResolvedValue({ ok: true });
  const discard = vi.fn().mockResolvedValue(undefined);
  const activity = createStageAndHash({
    repository: {
      ingestionSource,
      markFailed,
      beginAttempt: vi.fn(),
      recordStaging: vi.fn(),
      expireStaging: vi.fn(),
      publishObject: vi.fn(),
      markStored: vi.fn(),
    },
    store: { inspect, stage: vi.fn(), discard },
    profileId: 1,
    originHosts: [],
  });
  const run = () =>
    env.run(activity, { assetId: 1, generation: 2 }, "dispatch");
  return { env, ingestionSource, inspect, run, markFailed, discard };
}

it.each([
  [new StagedImageError("unsupported_image"), "unsupported_image", false],
  [new StagedImageError("decode_failed"), "decode_failed", false],
  [new BlobReadError("too_large", "private-key"), "too_large", false],
  [
    new BlobReadError("storage_unavailable", "private-key"),
    "storage_unavailable",
    true,
  ],
  [new BlobReadError("fetch_timeout", "private-key"), "fetch_timeout", true],
] as const)("records %s as an item failure", async (error, code, retryable) => {
  const { inspect, run, markFailed, discard } = setup();
  inspect.mockRejectedValue(error);
  await expect(run()).resolves.toEqual({ kind: "failed" });
  expect(markFailed).toHaveBeenCalledWith(
    { assetId: 1, generation: 2 },
    null,
    { code, message: code, retryable },
    "dispatch",
    "private-key",
  );
  expect(discard).toHaveBeenCalledTimes(retryable ? 0 : 1);
});

it("keeps a replacement when the failure no longer owns the key", async () => {
  const { inspect, run, markFailed, discard } = setup();
  inspect.mockRejectedValue(new StagedImageError("decode_failed"));
  markFailed.mockResolvedValue({ ok: false, reason: "content_changed" });
  await expect(run()).resolves.toEqual({ kind: "skipped" });
  expect(discard).not.toHaveBeenCalled();
});

it("sanitizes unexpected infrastructure failures", async () => {
  const { inspect, run } = setup();
  inspect.mockRejectedValue(new Error("private-key"));
  await expect(run()).rejects.toMatchObject({
    type: "publication_failed",
    nonRetryable: false,
    message: expect.not.stringContaining("private-key"),
    cause: undefined,
  });
});

it("rejects an unconfigured origin without exposing its signed URL", async () => {
  const { ingestionSource, run, markFailed } = setup();
  ingestionSource.mockResolvedValue({
    ok: true,
    value: {
      kind: "download",
      originUrl: "https://example.test/image?token=secret",
    },
  });
  await expect(run()).resolves.toEqual({ kind: "failed" });
  expect(markFailed).toHaveBeenCalledWith(
    { assetId: 1, generation: 2 },
    null,
    { code: "origin_denied", message: "origin_denied", retryable: false },
    "dispatch",
    null,
  );
});

it("propagates cancellation before reading the asset", async () => {
  const { env, ingestionSource, run } = setup();
  env.cancel();
  await expect(run()).rejects.toBeInstanceOf(CancelledFailure);
  expect(ingestionSource).not.toHaveBeenCalled();
});
