import {
  isSearchThumbnailKey,
  type ProductSearchErrorCode,
  type ProductSearchResponseDto,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_SUGGESTIONS_MAX,
  type SearchOptionsDto,
  type SearchProductsDto,
} from "@projectx/models";
import axios, { isAxiosError } from "axios";
import {
  productAPIUrl,
  publicImageBucket,
  searchAPIUrl,
  semanticSearch,
} from "@/config/app.config.server";
import {
  type CatalogPage,
  type PriceOrder,
  priceOrder,
  type SearchPage,
} from "@/types/catalog";

const PAGE_SIZE = 12;
/** The search service gives up on a statement after five seconds */
const SEARCH_TIMEOUT_MS = 6000;
/** Shorter on the first page, because its fallback still has to answer */
const FIRST_PAGE_TIMEOUT_MS = 3000;

const PRODUCT_ID_MAX = 2 ** 31 - 1;

export type CatalogFilters = {
  category?: string;
  search?: string;
  sort?: PriceOrder;
};

/** What a catalog URL asks for. Without `search` it's plain browsing. */
export function readCatalogFilters({ searchParams }: URL): CatalogFilters {
  const search = searchParams
    .get("search")
    ?.replaceAll("\0", "")
    .trim()
    .slice(0, SEARCH_QUERY_MAX_LENGTH);
  return {
    category: searchParams.get("category") || undefined,
    search: search || undefined,
    sort: priceOrder(searchParams),
  };
}

/** Product whose similar products a catalog URL asks for */
export function readSimilar({ searchParams }: URL): number | undefined {
  const id = Number(searchParams.get("similar"));
  return Number.isInteger(id) && id > 0 && id <= PRODUCT_ID_MAX
    ? id
    : undefined;
}

export function readPageNumber({ searchParams }: URL): number {
  const page = Number(searchParams.get("page") ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw new Response(null, { status: 400 });
  return page;
}

/** A proxy can answer 200 with a page of its own */
function checkPage(products: unknown, total: unknown) {
  if (!Array.isArray(products) || typeof total !== "number")
    throw new Error("Unexpected catalog response");
}

export async function browseProducts(
  filters: CatalogFilters,
  page: number,
  signal: AbortSignal,
  limit = PAGE_SIZE,
): Promise<CatalogPage> {
  const { data } = await axios.get<CatalogPage>(`${productAPIUrl}/product`, {
    params: { ...filters, page, limit },
    timeout: 5000,
    signal,
  });
  checkPage(data?.products, data?.total);
  return data;
}

export async function requestSearch(
  path: "" | "/image" | "/page" | `/${number}/similar`,
  body: SearchProductsDto | FormData | (SearchOptionsDto & { url: string }),
  timeout: number,
  signal: AbortSignal,
): Promise<SearchPage> {
  const { data } = await axios.post<ProductSearchResponseDto>(
    `${searchAPIUrl}/search/products${path}`,
    body,
    { timeout, signal, ...(path === "/page" && { maxRedirects: 0 }) },
  );
  checkPage(data?.products, data?.totalEstimate);
  return {
    products: data.products.map((product, index) => {
      const score = data.scores?.[index];
      const key = score?.thumbnailKey;
      return {
        ...product,
        thumbnailUrl:
          publicImageBucket &&
          score?.productId === product.id &&
          isSearchThumbnailKey(key)
            ? new URL(key, publicImageBucket).href
            : undefined,
      };
    }),
    total: data.totalEstimate,
    ...(data.suggestionsOnly === true && { suggestionsOnly: true }),
    totalIsCapped: data.totalIsCapped,
    degraded: data.degraded,
    fallback: false,
    mode: data.mode,
    next: data.cursor ? { cursor: data.cursor } : null,
  };
}

/** Matches the words as written, without ranking or typo correction. */
export async function searchFallback(
  filters: CatalogFilters,
  page: number,
  signal: AbortSignal,
  suggest = false,
): Promise<SearchPage> {
  const { products, total } = await browseProducts(
    filters,
    page,
    signal,
    suggest ? SEARCH_SUGGESTIONS_MAX : PAGE_SIZE,
  );
  return {
    products,
    total,
    totalIsCapped: false,
    degraded: true,
    fallback: true,
    mode: "lexical",
    next:
      !suggest && products.length && page * PAGE_SIZE < total
        ? { page: page + 1 }
        : null,
  };
}

/** First page of a text search. An outage of the service only degrades it. */
export async function searchProducts(
  filters: CatalogFilters,
  signal: AbortSignal,
  suggest = false,
): Promise<SearchPage> {
  if (searchAPIUrl) {
    const { search, category } = filters;
    try {
      return await requestSearch(
        "",
        {
          q: search,
          ...(category && { categories: [category] }),
          ...(suggest && { suggest }),
        },
        FIRST_PAGE_TIMEOUT_MS,
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      console.error(
        "Search service error, using the product service:",
        error instanceof Error ? error.message : error,
      );
    }
  }
  return searchFallback(filters, 1, signal, suggest);
}

const REFUSALS: Partial<Record<ProductSearchErrorCode, number>> = {
  PRODUCT_NOT_FOUND: 404,
  PRODUCT_NOT_INDEXED: 409,
  IMAGE_TOO_LARGE: 413,
  UNSUPPORTED_IMAGE: 415,
  INVALID_IMAGE: 422,
};

/** What the shopper can act on keeps its status, the rest is an outage */
export function searchRefused(error: unknown): Response {
  const code =
    isAxiosError<{ code?: ProductSearchErrorCode }>(error) &&
    error.response?.data?.code;
  return new Response(null, { status: (code && REFUSALS[code]) || 503 });
}

/** Products whose image looks like the one of a product. It has no fallback. */
export async function similarProducts(
  id: number,
  category: string | undefined,
  signal: AbortSignal,
): Promise<SearchPage> {
  if (!semanticSearch) throw new Response(null, { status: 503 });
  const options: SearchOptionsDto = category ? { categories: [category] } : {};
  try {
    return await requestSearch(
      `/${id}/similar`,
      options,
      SEARCH_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    throw searchRefused(error);
  }
}

/** Browsers may cache a 410 unless told otherwise */
const searchExpired = () =>
  new Response(null, { status: 410, headers: { "Cache-Control": "no-store" } });

/**
 * Next page of a search. A cursor only means something to the search service,
 * so there is no fallback: 410 asks for a new search, 502 for a retry.
 */
export async function searchNextPage(
  cursor: string,
  signal: AbortSignal,
  reorder?: PriceOrder,
): Promise<SearchPage> {
  if (!searchAPIUrl) throw searchExpired();
  try {
    return await requestSearch(
      "",
      { cursor, reorder },
      SEARCH_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    // 400 is a cursor signed with another secret
    if (status === 410 || status === 400) throw searchExpired();
    throw new Response(null, { status: 502 });
  }
}
