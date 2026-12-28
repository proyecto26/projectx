import { type DynamicModule, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER } from "@nestjs/core";
import { createLoggerOptions } from "@projectx/core";
import { PrismaModule, PrismaService, SearchSchemaModule } from "@projectx/db";
import { LoggerModule } from "nestjs-pino";

import type { HttpConfig } from "../config";
import { HealthController } from "./health/health.controller";
import { IndexingWorkerService } from "./indexing/indexing-worker.service";
import { createProductPageImageReader } from "./products/product-page-image";
import {
  PageInputFilter,
  ProductPageSearchController,
} from "./products/product-page-search.controller";
import {
  PRODUCT_PAGE_READER,
  ProductPageSearchService,
} from "./products/product-page-search.service";
import { ProductSearchController } from "./products/product-search.controller";
import {
  CURSOR_SECRET,
  ProductSearchService,
} from "./products/product-search.service";
import { QueryEmbedder } from "./products/query-embedder";
import { SemanticSearchController } from "./products/semantic-search.controller";

/** One process: HTTP search and the Temporal worker that indexes images */
@Module({})
// biome-ignore lint/complexity/noStaticOnlyClass: This is a standard NestJS pattern for dynamic modules.
export class AppModule {
  static forConfig(config: HttpConfig): DynamicModule {
    const { semantic } = config;
    const pageSearch = semantic && config.pageSearch;
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              app: {
                port: config.port,
                environment: config.environment,
                apiPrefix: "search",
                allowedOrigins: [],
                rateLimit: false,
              },
              swagger: {
                title: "Search API",
                description: "Product search, internal network only",
                version: "1.0",
              },
            }),
          ],
        }),
        LoggerModule.forRoot({
          // A rejected field name or query string could contain a private URL.
          exclude: ["products/page"],
          pinoHttp: createLoggerOptions(config.logLevel, "search"),
        }),
        PrismaModule,
        SearchSchemaModule,
      ],
      controllers: [
        HealthController,
        ProductSearchController,
        ...(pageSearch ? [ProductPageSearchController] : []),
        ...(semantic ? [SemanticSearchController] : []),
      ],
      providers: [
        { provide: CURSOR_SECRET, useValue: config.cursorSecret },
        // Without it every search is lexical
        ...(semantic
          ? [
              {
                provide: QueryEmbedder,
                inject: [PrismaService],
                useFactory: (prisma: PrismaService) =>
                  new QueryEmbedder(semantic, prisma),
              },
            ]
          : []),
        { provide: APP_FILTER, useClass: PageInputFilter },
        ...(pageSearch
          ? [
              {
                provide: PRODUCT_PAGE_READER,
                useValue: createProductPageImageReader(pageSearch),
              },
              ProductPageSearchService,
            ]
          : []),
        ProductSearchService,
        IndexingWorkerService,
      ],
    };
  }
}
