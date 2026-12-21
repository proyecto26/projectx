import type { Fence, SearchRepositoryService } from "@projectx/db";
import {
  BlobReadError,
  type S3StagingStore,
} from "@projectx/embeddings/ingestion";
import type { Publication } from "../../workflows/ingestAsset.workflow";

export type PublicationDependencies = {
  repository: Pick<
    SearchRepositoryService,
    | "ingestionSource"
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
  // Reread after expiry or a concurrent key change. Bound churn per attempt.
  for (let pass = 0; pass < 3; pass++) {
    signal.throwIfAborted();
    const source = await repository.ingestionSource(fence);
    if (!source.ok || source.value.kind === "embedded")
      return { kind: "skipped" };
    if (source.value.kind === "stored")
      return { kind: "stored", generation: fence.generation, profileId };

    let key: string;
    if (source.value.kind === "download") {
      signal.throwIfAborted();
      const bytes = await download(source.value.originUrl, signal);
      signal.throwIfAborted();
      const candidate = await store.stage(bytes, signal);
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
        throw error;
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
    await inspected.copyTo(storageKey, signal);
    signal.throwIfAborted();
    const stored = await repository.markStored(
      { assetId: fence.assetId, generation },
      storageKey,
      key,
    );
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
