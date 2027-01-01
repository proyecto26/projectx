import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { plainToInstance, Transform } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

export const SEARCH_QUERY_MAX_LENGTH = 200;
export const SEARCH_PAGE_MAX = 48;
export const SEARCH_SUGGESTIONS_MAX = 5;
/** Largest image of `POST /search/products/image` */
export const SEARCH_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** PostgreSQL text can't hold a NUL character */
const cleanText = (value: unknown) =>
  typeof value === "string" ? value.replaceAll("\0", "").trim() : value;

/** The filters and page size of any new search */
export class SearchOptionsDto {
  @ApiPropertyOptional({
    description: "Product categories, any of them",
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map(cleanText) : value,
  )
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(100, { each: true })
  categories?: string[];

  @ApiPropertyOptional({
    description: "Lowest estimated price, inclusive",
    type: Number,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({
    description: "Highest estimated price, inclusive",
    type: Number,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  maxPrice?: number;

  @ApiPropertyOptional({
    description: `Products per page, 12 by default. With suggest at most ${SEARCH_SUGGESTIONS_MAX}, which is also its default`,
    maximum: SEARCH_PAGE_MAX,
    minimum: 1,
    type: Number,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(SEARCH_PAGE_MAX)
  limit?: number;
}

/** Optional words alongside a photo, also used by text searches */
export class SearchQueryDto extends SearchOptionsDto {
  @ApiPropertyOptional({
    description: "Search words, required without a photo or cursor",
    maxLength: SEARCH_QUERY_MAX_LENGTH,
    type: String,
  })
  @IsOptional()
  @Transform(({ value }) => cleanText(value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(SEARCH_QUERY_MAX_LENGTH)
  q?: string;
}

/**
 * Body of `POST /search/products`. A new search sends `q` and its filters; the
 * next page sends only the `cursor` of the previous one, and maybe `limit`.
 */
export class SearchProductsDto extends SearchQueryDto {
  @ApiPropertyOptional({
    description: "Opaque cursor returned by the previous page",
    type: String,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  cursor?: string;

  @ApiPropertyOptional({
    description:
      "Start a price-ordered view of the entire result set identified by cursor",
    enum: ["asc", "desc"],
  })
  @IsOptional()
  @IsIn(["asc", "desc"])
  reorder?: "asc" | "desc";

  @ApiPropertyOptional({
    description: "Search as you type: a few products and never a cursor",
    type: Boolean,
  })
  @IsOptional()
  @IsBoolean()
  suggest?: boolean;
}

/** What isn't a JSON object stays as it is, and fails the validation */
const parseOptions = (value: unknown) => {
  try {
    return plainToInstance(SearchQueryDto, JSON.parse(String(value)));
  } catch {
    return value;
  }
};

/** Text part of the `POST /search/products/image` form, next to the `image` file */
export class SearchByImageDto {
  @ApiPropertyOptional({
    description: "SearchQueryDto as JSON",
    example: '{"q":"blue","categories":["Home"],"maxPrice":50}',
    type: String,
  })
  @IsOptional()
  @Transform(({ value }) => parseOptions(value))
  @IsObject()
  @ValidateNested()
  options?: SearchQueryDto;
}

export const SEARCH_PAGE_URL_MAX_BYTES = 2048;

/** JSON body of POST /search/products/page. Never send the URL as a query parameter. */
export class SearchByPageDto extends SearchOptionsDto {
  @ApiProperty({
    description:
      "An HTTPS product page on an approved host (up to 2048 UTF-8 bytes)",
    type: String,
    format: "uri",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(SEARCH_PAGE_URL_MAX_BYTES)
  url!: string;
}
