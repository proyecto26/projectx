import type { ProductDto } from "@projectx/models";

export type CatalogPage = { products: ProductDto[]; total: number };

/**
 * Where the next page of a search is. A cursor belongs to the search service, a
 * page number to its fallback, so a list never mixes both rankings.
 */
export type SearchPageParam = { cursor: string } | { page: number };

export type SearchPage = CatalogPage & {
  /** More products than `total` may match */
  totalIsCapped: boolean;
  /** The search service, or a part of it, was unavailable */
  degraded: boolean;
  /** Null on the last page. A page can be short, or empty, and not be the last. */
  next: SearchPageParam | null;
};
