import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  ParseFloatPipe,
  ParseIntPipe,
  Query,
} from "@nestjs/common";
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { ProductDto, ProductListResponseDto } from "@projectx/models";

import { AppService } from "./app.service";

const MAX_PAGE = 100_000;
const MAX_LIMIT = 48;

function positiveInteger(raw: unknown, name: string, max: number) {
  if (raw === undefined) return;
  if (
    typeof raw !== "string" ||
    !/^[0-9]+$/.test(raw) ||
    Number(raw) < 1 ||
    Number(raw) > max
  )
    throw new BadRequestException(
      `${name} must be an integer between 1 and ${max}`,
    );
  return Number(raw);
}

@ApiTags("Product")
@Controller()
export class AppController {
  constructor(@Inject(AppService) private readonly appService: AppService) {}

  /**
   * Endpoint to retrieve products with optional filtering by category, search, and pagination.
   * @returns ProductListResponseDto with products array and total count.
   */
  @ApiOperation({
    summary: "Get products",
    description:
      "Returns products with optional filtering by category, search, and pagination",
  })
  @ApiQuery({
    name: "category",
    required: false,
    description: "Filter by category",
  })
  @ApiQuery({
    name: "search",
    required: false,
    description: "Search by name or description",
  })
  @ApiQuery({
    name: "minPrice",
    required: false,
    type: Number,
    description: "Lowest estimated price",
  })
  @ApiQuery({
    name: "maxPrice",
    required: false,
    type: Number,
    description: "Highest estimated price",
  })
  @ApiQuery({
    name: "page",
    required: false,
    type: Number,
    description: "Page number (default: 1)",
    minimum: 1,
    maximum: MAX_PAGE,
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "Items per page (default: 12)",
    minimum: 1,
    maximum: MAX_LIMIT,
  })
  @ApiQuery({
    name: "sort",
    required: false,
    enum: ["asc", "desc"],
    description: "Order by estimated price. Omit for newest first.",
  })
  @ApiOkResponse({
    description: "Products retrieved successfully",
    type: ProductListResponseDto,
  })
  @Get()
  @HttpCode(HttpStatus.OK)
  getProducts(
    @Query("category") category?: string,
    @Query("search") search?: string,
    @Query("minPrice", new ParseFloatPipe({ optional: true }))
    minPrice?: number,
    @Query("maxPrice", new ParseFloatPipe({ optional: true }))
    maxPrice?: number,
    @Query("page") page?: unknown,
    @Query("limit") limit?: unknown,
    @Query("sort") sort?: unknown,
  ) {
    if (sort !== undefined && sort !== "asc" && sort !== "desc")
      throw new BadRequestException("sort must be asc or desc");
    return this.appService.getProductsFiltered({
      category,
      search,
      minPrice,
      maxPrice,
      page: positiveInteger(page, "page", MAX_PAGE),
      limit: positiveInteger(limit, "limit", MAX_LIMIT),
      sort,
    });
  }

  /**
   * Endpoint to retrieve all distinct product categories.
   * @returns Array of category strings.
   */
  @ApiOperation({
    summary: "Get categories",
    description: "Returns all distinct product categories",
  })
  @ApiOkResponse({
    description: "Categories retrieved successfully",
    type: [String],
  })
  @Get("categories")
  @HttpCode(HttpStatus.OK)
  getCategories() {
    return this.appService.getCategories();
  }

  /**
   * Endpoint to retrieve a single product by its ID.
   * @returns ProductDto for the matching product.
   */
  @ApiOperation({
    summary: "Get product by ID",
    description: "Returns a single product by its ID",
  })
  @ApiParam({ name: "id", type: Number, description: "Product ID" })
  @ApiOkResponse({
    description: "Product retrieved successfully",
    type: ProductDto,
  })
  @Get(":id")
  @HttpCode(HttpStatus.OK)
  async getProductById(@Param("id", ParseIntPipe) id: number) {
    const product = await this.appService.getProductById(id);
    if (!product) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }
    return product;
  }
}
