import type { ProductDto, ProductSearchMode } from "@projectx/models";

/** The scored copy is for display only. Keep imageUrl for the cart and product page. */
export type CatalogProduct = ProductDto & { thumbnailUrl?: string };
export type CatalogPage = { products: CatalogProduct[]; total: number };

/**
 * Where the next page of a search is. A cursor belongs to the search service, a
 * page number to its fallback, so a list never mixes both rankings.
 */
export type SearchPageParam = { cursor: string } | { page: number };

export type SearchPage = CatalogPage & {
  /** More products than `total` may match */
  totalIsCapped: boolean;
  suggestionsOnly?: boolean;
  /** The search service, or a part of it, was unavailable */
  degraded: boolean;
  /** The product service answered, because search couldn't */
  fallback: boolean;
  /** Only a lexical list leaves products out, so only its `total` counts matches */
  mode: ProductSearchMode;
  /** Null on the last page. A page can be short, or empty, and not be the last. */
  next: SearchPageParam | null;
};
