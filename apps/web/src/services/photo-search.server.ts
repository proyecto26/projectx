import { SEARCH_IMAGE_MAX_BYTES, type SearchQueryDto } from "@projectx/models";
import { PHOTO_TYPES } from "@projectx/ui";
import {
  type CatalogFilters,
  requestSearch,
  searchRefused,
} from "@/services/catalog.server";
import type { SearchPage } from "@/types/catalog";

/** An image waits up to 30 seconds in the search service */
const PHOTO_TIMEOUT_MS = 35000;
/** One inference runs at a time, so a third search would time out waiting */
let availableSearches = 2;
/** Photos on their way are held in memory */
const uploads = new Set<number>();
const MAX_UPLOADS = 8;
/** A stalled upload must not keep its slot. 10 MiB need 1.4 Mbit/s. */
const UPLOAD_TIMEOUT_MS = 60000;

async function limitedSearch<T>(run: () => Promise<T>) {
  if (!availableSearches) throw new Response(null, { status: 429 });
  availableSearches--;
  try {
    return await run();
  } finally {
    availableSearches++;
  }
}

async function readPhoto({ headers, body, signal }: Request): Promise<Blob> {
  const type = headers.get("Content-Type") ?? "";
  // Other sites can't send these types without a CORS preflight
  if (!PHOTO_TYPES.includes(type)) throw new Response(null, { status: 415 });
  const tooLarge = () => new Response(null, { status: 413 });
  if (Number(headers.get("Content-Length")) > SEARCH_IMAGE_MAX_BYTES)
    throw tooLarge();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (signal.aborted) throw new Response(null, { status: 503 });
  const reader = body?.getReader();
  const cancel = () => {
    // The connection may already have closed.
    void reader?.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  let late = false;
  // Canceling also ends the pending read
  const timeout = setTimeout(() => {
    late = true;
    cancel();
  }, UPLOAD_TIMEOUT_MS);
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > SEARCH_IMAGE_MAX_BYTES) throw tooLarge();
      chunks.push(value);
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
  if (late || signal.aborted) throw new Response(null, { status: 503 });
  return new Blob(chunks, { type });
}

/** First page of a search by photo. The photo is never stored. */
export async function searchByPhoto(
  request: Request,
  shopper: number,
  { category, search }: CatalogFilters,
): Promise<SearchPage> {
  // Across tabs and sessions, keep one slot until the search releases the photo.
  if (uploads.size >= MAX_UPLOADS || uploads.has(shopper))
    throw new Response(null, { status: 429 });
  uploads.add(shopper);
  try {
    const photo = await readPhoto(request);
    const options: SearchQueryDto = {
      q: search,
      ...(category && { categories: [category] }),
    };
    const form = new FormData();
    form.append("image", photo, "photo");
    form.append("options", JSON.stringify(options));
    return await limitedSearch(() =>
      requestSearch("/image", form, PHOTO_TIMEOUT_MS, request.signal).catch(
        (error: unknown) => {
          throw searchRefused(error);
        },
      ),
    );
  } finally {
    uploads.delete(shopper);
  }
}
