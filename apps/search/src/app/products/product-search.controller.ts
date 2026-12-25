import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Res,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { ProductSearchResponseDto, SearchProductsDto } from "@projectx/models";
import type { Response } from "express";

import { ProductSearchService } from "./product-search.service";

@ApiTags("Search")
@Controller()
export class ProductSearchController {
  constructor(
    @Inject(ProductSearchService)
    private readonly productSearch: ProductSearchService,
  ) {}

  @ApiOperation({
    summary: "Search products",
    description:
      "Ranked products for a text query, a page at a time. The cursor pages the ranking computed by the first request.",
  })
  @ApiOkResponse({ type: ProductSearchResponseDto })
  @ApiBadRequestResponse({ description: "INVALID_SEARCH or INVALID_CURSOR" })
  @ApiGoneResponse({ description: "SEARCH_EXPIRED: run the search again" })
  @ApiServiceUnavailableResponse({ description: "SEARCH_UNAVAILABLE" })
  @Post("products")
  @HttpCode(HttpStatus.OK)
  search(
    @Body() request: SearchProductsDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductSearchResponseDto> {
    // The response, not the request: a request closes once its body is read
    const gone = new AbortController();
    response.once("close", () => gone.abort());
    return this.productSearch.search(request, gone.signal);
  }
}
