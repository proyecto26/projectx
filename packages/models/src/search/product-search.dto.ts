import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { ProductDto } from "../product/product.dto";

/** Which branches ranked the products */
export type ProductSearchMode = "lexical" | "vector" | "hybrid";

/** `code` of an error answered by the search service */
export type ProductSearchErrorCode =
  | "INVALID_SEARCH"
  | "INVALID_CURSOR"
  | "SEARCH_EXPIRED"
  | "SEARCH_UNAVAILABLE"
  | "IMAGE_TOO_LARGE"
  | "UNSUPPORTED_IMAGE"
  | "INVALID_IMAGE"
  | "PAGE_IMAGE_UNAVAILABLE"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_NOT_INDEXED";

/** Only published images may be appended to the public bucket URL. */
export function isSearchThumbnailKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    /^assets\/[1-9]\d*-[1-9]\d*-[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(key)
  );
}

/** Where a product stood in the ranking. A branch that didn't match it is null. */
export class ProductSearchScoreDto {
  @ApiProperty({ type: Number })
  productId!: number;

  @ApiPropertyOptional({
    description:
      "Published image scored for this product, omitted on lexical matches",
    type: String,
  })
  thumbnailKey?: string;

  @ApiProperty({ description: "Fused score, only for ordering", type: Number })
  score!: number;

  @ApiProperty({
    description:
      "Cosine similarity of the thumbnail. For similar products, the mean with the one of the text",
    type: Number,
    nullable: true,
  })
  similarity!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  lexicalScore!: number | null;

  @ApiProperty({
    description: "Full text match, or the trigram fallback for typos",
    enum: ["fts", "trigram"],
    nullable: true,
  })
  lexicalSource!: "fts" | "trigram" | null;

  @ApiProperty({ type: Number, nullable: true })
  vectorRank!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  lexicalRank!: number | null;
}

export class ProductSearchTimingsDto {
  @ApiProperty({
    description:
      "Wait for the query embedding, also when it failed. Null when none was asked for",
    type: Number,
    nullable: true,
  })
  embedMs!: number | null;

  @ApiProperty({ description: "Database time", type: Number })
  queryMs!: number;
}

export class ProductSearchResponseDto {
  @ApiProperty({ type: [ProductDto], description: "Best match first" })
  products!: ProductDto[];

  @ApiProperty({
    type: [ProductSearchScoreDto],
    description: "One entry per product, in the same order",
  })
  scores!: ProductSearchScoreDto[];

  @ApiProperty({
    description: "Send it back for the next page, null on the last one",
    type: String,
    nullable: true,
  })
  cursor!: string | null;

  @ApiProperty({
    description: "Length of the ranked list, at most 200, or 8 without words",
    type: Number,
  })
  totalEstimate!: number;

  @ApiProperty({
    description: "The list reached its cap, so more products may match",
    type: Boolean,
  })
  totalIsCapped!: boolean;

  @ApiPropertyOptional({
    description:
      "Photo or product link returned only weak suggestions on the first page",
    type: Boolean,
  })
  suggestionsOnly?: boolean;

  @ApiProperty({ enum: ["lexical", "vector", "hybrid"] })
  mode!: ProductSearchMode;

  @ApiProperty({
    description: "A branch the query needed was unavailable",
    type: Boolean,
  })
  degraded!: boolean;

  @ApiProperty({
    description: "The ranking may miss products (approximate scan only)",
    type: Boolean,
  })
  partial!: boolean;

  @ApiProperty({
    description:
      "Products of this page dropped because they changed after the search",
    type: Number,
  })
  removedSinceSearch!: number;

  @ApiProperty({ type: ProductSearchTimingsDto })
  timings!: ProductSearchTimingsDto;
}
