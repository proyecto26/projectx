import { SEARCH_IMAGE_MAX_BYTES, type SearchQueryDto } from "@projectx/models";
import { PHOTO_TYPES } from "@projectx/ui";
import { isAxiosError } from "axios";
import { z } from "zod";
import { pageSearch, semanticSearch } from "@/config/app.config.server";
import {
  type CatalogFilters,
  requestSearch,
  searchRefused,
} from "@/services/catalog.server";
import type { SearchPage } from "@/types/catalog";

/** An image waits up to 30 seconds in the search service */
const PHOTO_TIMEOUT_MS = 35000;
const PAGE_TIMEOUT_MS = 50000;
const PAGE_BODY_MAX_BYTES = 4096;
const link = z.strictObject({
  url: z.string().refine((value) => {
    if (
      !/^https:\/\/[^/@?#]+(?:[/?#]|$)/i.test(value) ||
      /[\s\\"]/.test(value) ||
      new TextEncoder().encode(value).length > 2048
    )
      return false;
    const target = URL.parse(value);
    return !!target && !target.username && !target.password && !target.port;
  }),
});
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

async function readUpload(
  { headers, body, signal }: Request,
  page: boolean,
): Promise<Blob> {
  const type = headers.get("Content-Type") ?? "";
  // Other sites can't send these types without a CORS preflight
  if (!(page ? type === "application/json" : PHOTO_TYPES.includes(type)))
    throw new Response(null, { status: 415 });
  const limit = page ? PAGE_BODY_MAX_BYTES : SEARCH_IMAGE_MAX_BYTES;
  const tooLarge = () => new Response(null, { status: 413 });
  if (Number(headers.get("Content-Length")) > limit) throw tooLarge();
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
      if (size > limit) throw tooLarge();
      chunks.push(value);
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
  if (late || signal.aborted) throw new Response(null, { status: 503 });
  return new Blob(chunks, { type });
}

/** Send a product link only to the configured search service. */
async function searchPageImage(
  body: Blob,
  category: string | undefined,
  signal: AbortSignal,
) {
  const input = link.safeParse(
    await new Response(body).json().catch(() => null),
  );
  if (!input.success) throw new Response(null, { status: 400 });
  try {
    return await limitedSearch(() =>
      requestSearch(
        "/page",
        {
          url: input.data.url,
          ...(category && { categories: [category] }),
        },
        PAGE_TIMEOUT_MS,
        signal,
      ),
    );
  } catch (error) {
    if (error instanceof Response) throw error;
    const response = isAxiosError<{ code?: string }>(error)
      ? error.response
      : undefined;
    const status = response?.status;
    const code = response?.data?.code;
    if (
      status === 404 ||
      (status === 400 && code === "INVALID_SEARCH") ||
      (status === 422 && code === "PAGE_IMAGE_UNAVAILABLE")
    )
      throw new Response(null, { status });
    throw new Response(null, { status: 503 });
  }
}

/** First page of a search by photo or product link. Neither is stored. */
export async function searchByPhoto(
  request: Request,
  shopper: number,
  { category, search }: CatalogFilters,
): Promise<SearchPage> {
  const target = new URL(request.url);
  const page = target.searchParams.has("page");
  if (page) {
    if (!semanticSearch || !pageSearch)
      throw new Response(null, { status: 404 });
    const origin = request.headers.get("Origin");
    const site = request.headers.get("Sec-Fetch-Site");
    // The TLS gateway preserves Host and overwrites X-Forwarded-Proto.
    if (request.headers.get("X-Forwarded-Proto") === "https")
      target.protocol = "https:";
    if (origin !== target.origin || (site && site !== "same-origin"))
      throw new Response(null, { status: 403 });
    if (search) throw new Response(null, { status: 400 });
  }
  // Across tabs and sessions, keep one slot until the search releases the photo.
  if (uploads.size >= MAX_UPLOADS || uploads.has(shopper))
    throw new Response(null, { status: 429 });
  uploads.add(shopper);
  try {
    const photo = await readUpload(request, page);
    if (page) return await searchPageImage(photo, category, request.signal);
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
