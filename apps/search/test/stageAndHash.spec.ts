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
  const activity = createStageAndHash({
    repository: {
      ingestionSource,
      recordStaging: vi.fn(),
      expireStaging: vi.fn(),
      publishObject: vi.fn(),
      markStored: vi.fn(),
    },
    store: { inspect, stage: vi.fn(), discard: vi.fn() },
    profileId: 1,
    originHosts: [],
  });
  const run = () =>
    env.run(activity, { assetId: 1, generation: 2 }, "dispatch");
  return { env, ingestionSource, inspect, run };
}

it.each([
  [new StagedImageError("unsupported_image"), "unsupported_image", true],
  [
    new BlobReadError("storage_unavailable", "private-key"),
    "storage_unavailable",
    false,
  ],
  [new Error("private-key"), "publication_failed", false],
] as const)("limits a publication error to a safe code %s", async (error, type, nonRetryable) => {
  const { inspect, run } = setup();
  inspect.mockRejectedValue(error);
  await expect(run()).rejects.toMatchObject({
    type,
    nonRetryable,
    message: expect.not.stringContaining("private-key"),
    cause: undefined,
  });
});

it("rejects an unconfigured origin without exposing its signed URL", async () => {
  const { ingestionSource, run } = setup();
  ingestionSource.mockResolvedValue({
    ok: true,
    value: {
      kind: "download",
      originUrl: "https://example.test/image?token=secret",
    },
  });
  await expect(run()).rejects.toMatchObject({
    type: "origin_denied",
    nonRetryable: true,
    message: "Image rejected",
  });
});

it("propagates cancellation before reading the asset", async () => {
  const { env, ingestionSource, run } = setup();
  env.cancel();
  await expect(run()).rejects.toBeInstanceOf(CancelledFailure);
  expect(ingestionSource).not.toHaveBeenCalled();
});
