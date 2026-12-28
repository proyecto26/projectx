import {
  type ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import {
  ApiBadRequestResponse,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from "@nestjs/swagger";
import { ProductSearchResponseDto, SearchByPageDto } from "@projectx/models";
import type { Request, Response } from "express";
import { clientSignal } from "./client-signal";
import {
  invalidPage,
  ProductPageSearchService,
} from "./product-page-search.service";

// Malformed JSON and requests to a disabled endpoint fail before the controller.
// Their errors and DTO validation messages can quote a submitted URL.
@Catch(BadRequestException, NotFoundException)
export class PageInputFilter extends BaseExceptionFilter {
  catch(error: BadRequestException | NotFoundException, host: ArgumentsHost) {
    const request = host.switchToHttp().getRequest<Request>();
    if (!/^\/search\/products\/page\/?(?:\?|$)/i.test(request.originalUrl))
      return super.catch(error, host);
    super.catch(
      error instanceof NotFoundException
        ? new NotFoundException()
        : invalidPage(),
      host,
    );
  }
}

@ApiTags("Search")
@Controller("products")
export class ProductPageSearchController {
  constructor(
    @Inject(ProductPageSearchService)
    private readonly pages: ProductPageSearchService,
  ) {}

  @ApiOperation({
    summary: "Search by the main image of an approved product page",
    description:
      "Find up to eight similar products within 45 seconds. The submitted URL stays private.",
  })
  @ApiConsumes("application/json")
  @ApiOkResponse({ type: ProductSearchResponseDto })
  @ApiBadRequestResponse({ description: "INVALID_SEARCH" })
  @ApiUnprocessableEntityResponse({ description: "PAGE_IMAGE_UNAVAILABLE" })
  @ApiServiceUnavailableResponse({ description: "SEARCH_UNAVAILABLE" })
  @Post("page")
  @HttpCode(HttpStatus.OK)
  search(
    @Body() body: SearchByPageDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductSearchResponseDto> {
    if (!request.is("application/json") || request.originalUrl.includes("?"))
      throw invalidPage();
    return this.pages.search(body, clientSignal(response));
  }
}
