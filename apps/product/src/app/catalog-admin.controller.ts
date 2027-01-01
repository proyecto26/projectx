import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  AdminGuard,
  AuthenticatedUser,
  type AuthUser,
  JwtAuthGuard,
} from "@projectx/core";
import { ProductRepositoryService } from "@projectx/db";
import { ProductDto } from "@projectx/models";
import { plainToInstance } from "class-transformer";
import { CatalogEntry, CatalogQuery, CatalogStatus } from "./catalog-admin.dto";

function item(product: object) {
  return plainToInstance(ProductDto, product, {
    excludeExtraneousValues: true,
    enableImplicitConversion: true,
  });
}

// The browser and the indexer use the public URL. Never fetch arbitrary
// addresses from the administration request.
function imageUrl(value: string) {
  if (!value) return null;
  if (URL.canParse(value)) {
    const url = new URL(value);
    const bucket = process.env.S3_PUBLIC_URL;
    const publicOrigin =
      bucket && URL.canParse(bucket) ? new URL(bucket).origin : undefined;
    // Local development serves the store bucket over HTTP.
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      !url.username &&
      !url.password &&
      ((url.origin === publicOrigin &&
        (url.protocol === "https:" || (local && url.protocol === "http:"))) ||
        (url.protocol === "https:" &&
          !url.port &&
          (url.hostname === "huggingface.co" ||
            url.hostname.endsWith(".hf.co") ||
            url.hostname.endsWith(".unsplash.com") ||
            url.hostname.endsWith(".githubusercontent.com"))))
    )
      return url.href;
  }
  throw new BadRequestException(
    "Choose an HTTPS image from the store bucket or a supported catalog source",
  );
}

@ApiTags("Admin products")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller("admin/products")
export class CatalogAdminController {
  constructor(
    @Inject(ProductRepositoryService)
    private readonly products: ProductRepositoryService,
  ) {}

  @Get()
  async list(@Query() query: CatalogQuery) {
    const { products, total, limit } = await this.products.catalogPage(
      query.page,
      query.search,
      query.status,
    );
    return { products: products.map(item), total, limit };
  }

  @Get(":id")
  async get(@Param("id", ParseIntPipe) id: number) {
    const product =
      Number.isSafeInteger(id) &&
      id > 0 &&
      id <= 2147483647 &&
      (await this.products.findProductById(id));
    if (!product) throw new NotFoundException("Product not found");
    return item(product);
  }

  @Post()
  async create(
    @AuthenticatedUser() owner: AuthUser,
    @Body() body: CatalogEntry,
  ) {
    const product = await this.products.createProduct(owner.id, {
      ...body,
      imageUrl: imageUrl(body.imageUrl),
      sku: `PX-${randomUUID()}`,
      tags: [],
      downloadUrls: [],
      managedByStore: true,
    });
    return item(product);
  }

  @Put(":id")
  async edit(
    @Param("id", ParseIntPipe) id: number,
    @Body() body: CatalogEntry,
  ) {
    await this.get(id);
    return item(
      await this.products.updateProduct(id, {
        ...body,
        imageUrl: imageUrl(body.imageUrl),
        managedByStore: true,
      }),
    );
  }

  @Patch(":id/status")
  async changeStatus(
    @Param("id", ParseIntPipe) id: number,
    @Body() body: CatalogStatus,
  ) {
    await this.get(id);
    return item(
      await this.products.updateProduct(id, {
        status: body.status,
        managedByStore: true,
      }),
    );
  }
}
