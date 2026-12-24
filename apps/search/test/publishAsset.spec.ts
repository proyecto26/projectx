import { BlobReadError } from "@projectx/embeddings/ingestion";
import { expect, it, vi } from "vitest";
import { publishAsset } from "../src/app/activities/publish-asset";

const fence = { assetId: 12, generation: 1 };
const staged = {
  ok: true,
  value: { kind: "staged", stagingKey: "winner" },
} as const;
const origin = {
  ok: true,
  value: { kind: "download", originUrl: "https://example.org/a" },
} as const;
const stored = { kind: "stored", generation: 2, profileId: 7 };

function setup() {
  const controller = new AbortController();
  const { signal } = controller;
  const copyTo = vi.fn().mockResolvedValue(undefined);
  const object = {
    sha256: "a".repeat(64),
    ext: "png",
    contentType: "image/png",
    bytes: 3,
  };
  const store = {
    inspect: vi.fn().mockResolvedValue({ object, copyTo }),
    stage: vi.fn().mockResolvedValue("candidate"),
    discard: vi.fn().mockResolvedValue(undefined),
  };
  const repository = {
    ingestionSource: vi.fn().mockResolvedValue(staged),
    recordStaging: vi.fn().mockResolvedValue({ ok: true, value: "winner" }),
    expireStaging: vi.fn().mockResolvedValue({ ok: true, value: "download" }),
    publishObject: vi.fn().mockResolvedValue({
      ok: true,
      value: { generation: 2, storageKey: "destination", changed: true },
    }),
    markFailed: vi.fn().mockResolvedValue({ ok: true }),
    beginAttempt: vi.fn().mockResolvedValue({ included: [fence] }),
    markStored: vi.fn().mockResolvedValue({ ok: true, value: null }),
  };
  const download = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));
  const run = () =>
    publishAsset(
      { repository, store, download, profileId: 7 },
      fence,
      "dispatch",
      signal,
    );
  return {
    run,
    controller,
    signal,
    repository,
    store,
    object,
    copyTo,
    download,
  };
}

it("copies the inspected winner and commits the returned generation before cleanup", async () => {
  const { run, repository, store, object, copyTo, signal } = setup();
  repository.ingestionSource.mockResolvedValueOnce(origin);
  await expect(run()).resolves.toEqual(stored);
  expect(repository.recordStaging).toHaveBeenCalledWith(fence, "candidate");
  expect(store.discard.mock.calls.map(([key]) => key)).toEqual([
    "candidate",
    "winner",
  ]);
  expect(store.inspect).toHaveBeenCalledWith("winner", signal);
  expect(repository.publishObject).toHaveBeenCalledWith(
    fence,
    object,
    "winner",
  );
  expect(copyTo).toHaveBeenCalledWith("destination", signal);
  expect(repository.markStored).toHaveBeenCalledWith(
    { assetId: 12, generation: 2 },
    "destination",
    "winner",
  );
  expect(repository.markStored.mock.invocationCallOrder[0]).toBeLessThan(
    store.discard.mock.invocationCallOrder[1],
  );
});
it("does not discard a candidate after a lost staging reply", async () => {
  const { run, repository, store, download } = setup();
  repository.ingestionSource.mockResolvedValueOnce(origin);
  repository.recordStaging.mockRejectedValueOnce(new Error("lost"));
  await expect(run()).rejects.toThrow("lost");
  expect(store.discard).not.toHaveBeenCalled();
  repository.ingestionSource.mockResolvedValueOnce({
    ok: true,
    value: { kind: "staged", stagingKey: "candidate" },
  });
  await expect(run()).resolves.toEqual(stored);
  expect(download).toHaveBeenCalledTimes(1);
});
it("preserves the staging key on a failed copy and reinspects on retry", async () => {
  const { run, copyTo, repository, store } = setup();
  copyTo.mockRejectedValueOnce(new Error("precondition failed"));
  await expect(run()).rejects.toThrow("precondition failed");
  expect(repository.markStored).not.toHaveBeenCalled();
  expect(store.discard).not.toHaveBeenCalled();
  await run();
  expect(store.inspect).toHaveBeenCalledTimes(2);
});
it("leaves a cancelled copy for repair", async () => {
  const { run, controller, copyTo, repository, store } = setup();
  copyTo.mockImplementationOnce(async () => controller.abort());
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(repository.markStored).not.toHaveBeenCalled();
  expect(store.discard).not.toHaveBeenCalled();
});
it("retries an expired origin in the same dispatch", async () => {
  const { run, store, repository, download } = setup();
  store.inspect.mockRejectedValueOnce(
    new BlobReadError("object_missing", "gone"),
  );
  repository.ingestionSource
    .mockResolvedValueOnce(staged)
    .mockResolvedValueOnce(origin);
  await expect(run()).resolves.toEqual(stored);
  expect(repository.expireStaging).toHaveBeenCalledWith(
    fence,
    "winner",
    "dispatch",
  );
  expect(download).toHaveBeenCalledTimes(1);
});
it("ends an expired upload but never expires a timed out read", async () => {
  const { run, store, repository } = setup();
  store.inspect
    .mockRejectedValueOnce(new BlobReadError("fetch_timeout", "timeout"))
    .mockRejectedValueOnce(new BlobReadError("object_missing", "gone"));
  await expect(run()).resolves.toEqual({ kind: "failed" });
  expect(repository.expireStaging).not.toHaveBeenCalled();
  repository.expireStaging.mockResolvedValueOnce({
    ok: true,
    value: "expired",
  });
  await expect(run()).resolves.toEqual({ kind: "failed" });
  expect(repository.publishObject).not.toHaveBeenCalled();
});
it("stops after deletion and resumes an acknowledged copy without another write", async () => {
  const { run, store, repository } = setup();
  repository.ingestionSource
    .mockResolvedValueOnce({ ok: false, reason: "deleted" })
    .mockResolvedValueOnce({ ok: true, value: { kind: "stored" } });
  await expect(run()).resolves.toEqual({ kind: "skipped" });
  await expect(run()).resolves.toEqual({ ...stored, generation: 1 });
  expect(store.inspect).not.toHaveBeenCalled();
});
