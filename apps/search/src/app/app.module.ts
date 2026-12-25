import { type DynamicModule, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { createLoggerOptions } from "@projectx/core";
import { PrismaModule, SearchSchemaModule } from "@projectx/db";
import { LoggerModule } from "nestjs-pino";

import type { HttpConfig } from "../config";
import { HealthController } from "./health/health.controller";
import { IndexingWorkerService } from "./indexing/indexing-worker.service";
import { ProductSearchController } from "./products/product-search.controller";
import {
  CURSOR_SECRET,
  ProductSearchService,
} from "./products/product-search.service";

/** One process: HTTP search and the Temporal worker that indexes images */
@Module({})
// biome-ignore lint/complexity/noStaticOnlyClass: This is a standard NestJS pattern for dynamic modules.
export class AppModule {
  static forConfig(config: HttpConfig): DynamicModule {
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
          pinoHttp: createLoggerOptions(config.logLevel, "search"),
        }),
        PrismaModule,
        SearchSchemaModule,
      ],
      controllers: [HealthController, ProductSearchController],
      providers: [
        { provide: CURSOR_SECRET, useValue: config.cursorSecret },
        ProductSearchService,
        IndexingWorkerService,
      ],
    };
  }
}
