import type { Fence, SearchRepositoryService } from "@projectx/db";
import {
  BlobReadError,
  type S3StagingStore,
  StagedImageError,
} from "@projectx/embeddings/ingestion";
import type { Publication } from "../../workflows/ingestAsset.workflow";
import { OriginError } from "./download-origin";

export type PublicationDependencies = {
  repository: Pick<
    SearchRepositoryService,
    | "ingestionSource"
    | "markFailed"
    | "beginAttempt"
    | "recordStaging"
    | "publishObject"
    | "markStored"
    | "expireStaging"
  >;
  store: Pick<S3StagingStore, "inspect" | "stage" | "discard">;
  download: (origin: string, signal: AbortSignal) => Promise<Uint8Array>;
  profileId: number;
};

// Cleanup must not fail an already committed publication. The private bucket's
// lifecycle also collects copies left behind by cancellation or a lost reply.
async function discard(
  store: PublicationDependencies["store"],
  key: string,
  signal: AbortSignal,
) {
  if (!signal.aborted) await store.discard(key, signal).catch(() => undefined);
}

/** Run inside the activity. Only the small Publication result crosses Temporal. */
export async function publishAsset(
  { repository, store, download, profileId }: PublicationDependencies,
  fence: Fence,
  dispatchId: string,
  signal: AbortSignal,
): Promise<Publication> {
  async function fail(
    error: unknown,
    current: Fence,
    key: string | null,
  ): Promise<Publication> {
    signal.throwIfAborted();
    let code:
      | OriginError["code"]
      | BlobReadError["kind"]
      | StagedImageError["code"];
    if (error instanceof BlobReadError) code = error.kind;
    else if (error instanceof OriginError || error instanceof StagedImageError)
      code = error.code;
    else throw error;
    const retryable =
      code === "fetch_failed" ||
      code === "fetch_timeout" ||
      code === "storage_unavailable" ||
      code === "object_missing";
    const recorded = await repository.markFailed(
      current,
      null,
      { code, message: code, retryable },
      dispatchId,
      key,
    );
    if (!recorded.ok) return { kind: "skipped" };
    if (!retryable && key) await discard(store, key, signal);
    return { kind: "failed" };
  }

  // Reread after expiry or a concurrent key change. Bound churn per attempt.
  for (let pass = 0; pass < 3; pass++) {
    signal.throwIfAborted();
    const source = await repository.ingestionSource(fence, dispatchId);
    if (!source.ok || source.value.kind === "embedded")
      return { kind: "skipped" };
    if (source.value.kind === "failed") return { kind: "failed" };
    if (source.value.kind === "stored")
      return { kind: "stored", generation: fence.generation, profileId };

    let key: string;
    if (source.value.kind === "download") {
      signal.throwIfAborted();
      let candidate: string;
      try {
        const bytes = await download(source.value.originUrl, signal);
        signal.throwIfAborted();
        candidate = await store.stage(bytes, signal);
      } catch (error) {
        return fail(error, fence, null);
      }
      signal.throwIfAborted();
      // A thrown transaction may have committed. Never discard on an ambiguous reply.
      const selected = await repository.recordStaging(fence, candidate);
      if (!selected.ok || selected.value !== candidate)
        await discard(store, candidate, signal);
      if (!selected.ok) continue;
      key = selected.value;
    } else {
      key = source.value.stagingKey;
    }

    signal.throwIfAborted();
    let inspected: Awaited<ReturnType<S3StagingStore["inspect"]>>;
    try {
      inspected = await store.inspect(key, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof BlobReadError && error.kind === "object_missing"))
        return fail(error, fence, key);
      const expired = await repository.expireStaging(fence, key, dispatchId);
      if (expired.ok && expired.value === "expired") return { kind: "failed" };
      continue;
    }
    signal.throwIfAborted();
    const reserved = await repository.publishObject(
      fence,
      inspected.object,
      key,
    );
    if (!reserved.ok) {
      if (reserved.reason === "content_changed") continue;
      return { kind: "skipped" };
    }
    const { generation, storageKey } = reserved.value;
    signal.throwIfAborted();
    const current = { assetId: fence.assetId, generation };
    if (generation !== fence.generation) {
      const { included } = await repository.beginAttempt(
        [current],
        dispatchId,
        900,
      );
      if (!included.length) return { kind: "skipped" };
      signal.throwIfAborted();
    }
    try {
      await inspected.copyTo(storageKey, signal);
    } catch (error) {
      return fail(error, current, key);
    }
    signal.throwIfAborted();
    const stored = await repository.markStored(current, storageKey, key);
    if (!stored.ok) {
      if (
        stored.reason === "content_changed" &&
        generation === fence.generation
      )
        continue;
      return { kind: "skipped" };
    }
    await discard(store, key, signal);
    return { kind: "stored", generation, profileId };
  }
  throw new Error("Staging source changed repeatedly");
}
