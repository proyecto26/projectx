import {
  SEARCH_IMAGE_MAX_BYTES,
  type SearchOptionsDto,
} from "@projectx/models";
import { PHOTO_TYPES } from "@projectx/ui";
import { requestSearch, searchRefused } from "@/services/catalog.server";
import type { SearchPage } from "@/types/catalog";

/** An image waits up to 30 seconds in the search service */
const PHOTO_TIMEOUT_MS = 35000;
/** One inference runs at a time, so a third search would time out waiting */
const searches = { free: 2 };
/** Photos on their way are held in memory */
const uploads = { free: 8 };
/** A stalled upload must not keep its slot. 10 MiB need 1.4 Mbit/s. */
const UPLOAD_TIMEOUT_MS = 60000;

async function limited<T>(slots: { free: number }, run: () => Promise<T>) {
  if (!slots.free) throw new Response(null, { status: 429 });
  slots.free--;
  try {
    return await run();
  } finally {
    slots.free++;
  }
}

async function readPhoto({ headers, body }: Request): Promise<Blob> {
  const type = headers.get("Content-Type") ?? "";
  // Other sites can't send these types without a CORS preflight
  if (!PHOTO_TYPES.includes(type)) throw new Response(null, { status: 415 });
  const tooLarge = () => new Response(null, { status: 413 });
  if (Number(headers.get("Content-Length")) > SEARCH_IMAGE_MAX_BYTES)
    throw tooLarge();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = body?.getReader();
  let late = false;
  // Canceling also ends the pending read
  const timeout = setTimeout(() => {
    late = true;
    void reader?.cancel();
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
  }
  if (late) throw new Response(null, { status: 503 });
  return new Blob(chunks, { type });
}

/** First page of a search by photo. The photo is never stored. */
export function searchByPhoto(
  request: Request,
  category?: string,
): Promise<SearchPage> {
  return limited(uploads, async () => {
    const photo = await readPhoto(request);
    const options: SearchOptionsDto = category
      ? { categories: [category] }
      : {};
    const form = new FormData();
    form.append("image", photo, "photo");
    form.append("options", JSON.stringify(options));
    return limited(searches, () =>
      requestSearch("/image", form, PHOTO_TIMEOUT_MS, request.signal).catch(
        (error: unknown) => {
          throw searchRefused(error);
        },
      ),
    );
  });
}
