import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  PayloadTooLargeException,
  Post,
  Res,
  UploadedFile,
  UseFilters,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from "@nestjs/swagger";
import {
  ProductSearchResponseDto,
  SEARCH_IMAGE_MAX_BYTES,
  SearchByImageDto,
  SearchOptionsDto,
} from "@projectx/models";
import type { Response } from "express";

import { clientSignal } from "./client-signal";
import { ProductSearchService, searchError } from "./product-search.service";

/** The upload stops at its limit before the service sees it */
@Catch(PayloadTooLargeException)
class UploadLimitFilter implements ExceptionFilter {
  catch(_: PayloadTooLargeException, host: ArgumentsHost) {
    const error = searchError(
      413,
      "IMAGE_TOO_LARGE",
      `The image is above ${SEARCH_IMAGE_MAX_BYTES} bytes`,
    );
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(error.getStatus())
      .json(error.getResponse());
  }
}

/** Searches that require a vector service. Not registered while SEARCH_SEMANTIC_ENABLED is off. */
@ApiTags("Search")
@ApiOkResponse({ type: ProductSearchResponseDto })
@ApiBadRequestResponse({ description: "INVALID_SEARCH" })
@ApiServiceUnavailableResponse({ description: "SEARCH_UNAVAILABLE" })
@Controller("products")
export class SemanticSearchController {
  constructor(
    @Inject(ProductSearchService)
    private readonly productSearch: ProductSearchService,
  ) {}

  @ApiOperation({
    summary: "Search products by image",
    description:
      "Up to 8 visual results alone. With options.q, rank by photo and words together, or by words alone when inference is unavailable. The photo is not stored.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      required: ["image"],
      properties: {
        image: { type: "string", format: "binary" },
        options: { type: "string", description: "SearchQueryDto as JSON" },
      },
    },
  })
  @ApiPayloadTooLargeResponse({ description: "IMAGE_TOO_LARGE" })
  @ApiUnsupportedMediaTypeResponse({ description: "UNSUPPORTED_IMAGE" })
  @ApiUnprocessableEntityResponse({ description: "INVALID_IMAGE" })
  @Post("image")
  @HttpCode(HttpStatus.OK)
  @UseFilters(UploadLimitFilter)
  // Without a destination, multer keeps the file in memory
  @UseInterceptors(
    FileInterceptor("image", {
      limits: { fileSize: SEARCH_IMAGE_MAX_BYTES, files: 1, fields: 1 },
    }),
  )
  image(
    @UploadedFile() image: { buffer: Buffer } | undefined,
    @Body() { options }: SearchByImageDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductSearchResponseDto> {
    if (!image?.buffer.length)
      throw searchError(400, "INVALID_SEARCH", "An image file is required");
    return this.productSearch.searchByImage(
      image.buffer,
      options ?? {},
      clientSignal(response),
    );
  }

  @ApiOperation({
    summary: "Find similar products",
    description:
      "Up to 8 products like this one in image and text. None when nothing is close enough",
  })
  @ApiNotFoundResponse({ description: "PRODUCT_NOT_FOUND" })
  @ApiConflictResponse({ description: "PRODUCT_NOT_INDEXED" })
  @Post(":id/similar")
  @HttpCode(HttpStatus.OK)
  similar(
    @Param("id", ParseIntPipe) id: number,
    @Body() options: SearchOptionsDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductSearchResponseDto> {
    return this.productSearch.similar(
      id,
      options ?? {},
      clientSignal(response),
    );
  }
}
