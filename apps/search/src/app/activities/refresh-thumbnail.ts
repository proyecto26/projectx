import { createHash } from "node:crypto";
import type { Fence, SearchRepositoryService } from "@projectx/db";
import {
  inspectStagedImage,
  type S3StagingStore,
} from "@projectx/embeddings/ingestion";

export type ThumbnailSource = {
  download: (origin: string, signal: AbortSignal) => Promise<Uint8Array>;
  store: Pick<S3StagingStore, "stage" | "discard">;
};

/** Revalidate one embedded image. Keep existing results available until
 * validated replacement bytes are durable and the current link is locked. */
export async function refreshThumbnail(
  { download, store }: ThumbnailSource,
  assets: Pick<SearchRepositoryService, "publishObject">,
  fence: Fence,
  sha256: string,
  productId: number,
  url: string,
  cancellation: AbortSignal,
): Promise<Fence | null> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(45_000)]);
  const bytes = await download(url, signal);
  signal.throwIfAborted();
  if (createHash("sha256").update(bytes).digest("hex") === sha256) return null;
  const object = await inspectStagedImage(bytes);
  signal.throwIfAborted();
  const key = await store.stage(bytes, signal);
  signal.throwIfAborted();
  const reserved = await assets.publishObject(fence, object, key, {
    productId,
    sourceImageUrl: url,
  });
  // Discard only a known loser. On an ambiguous commit the new generation
  // may need this key to finish publication through ingestion or repair.
  if (!reserved.ok) {
    await store.discard(key, signal).catch(() => undefined);
    return null;
  }
  return { assetId: fence.assetId, generation: reserved.value.generation };
}
