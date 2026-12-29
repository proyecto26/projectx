import {
  type NestApplicationOptions,
  type Type,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Environment } from "@projectx/models";
import { Logger, LoggerErrorInterceptor } from "nestjs-pino";

import { HealthController } from "../health/health.controller";
import { setupAppSecurity } from "../security";
import { setupAppSwagger } from "../swagger";

const TRUSTED_IPS = ["127.0.0.1"];

interface BootstrapOptions extends NestApplicationOptions {
  /** Only services whose requests require a running worker opt in. */
  worker?: Type<{ getStatus(): string }>;
}

let logger: Logger;

// Declare module for HMR support
declare const module: {
  hot?: {
    accept: (callback?: () => void) => void;
    dispose: (callback: () => void) => void;
  };
};

export async function bootstrapApp<T extends NestExpressApplication>(
  root: Type<unknown>,
  { worker, ...options }: BootstrapOptions = {},
) {
  try {
    const app = await NestFactory.create<T>(root, {
      ...options,
      bufferLogs: true,
      // Refuse new requests, including /health, before workers begin draining.
      return503OnClosing: true,
    });

    if (worker) app.get(HealthController).monitorWorker(app.get(worker));

    logger = app.get(Logger);
    app.useLogger(logger);
    app.useGlobalInterceptors(new LoggerErrorInterceptor());

    const configService = app.get(ConfigService);
    const env = configService.get("app.environment");
    const port = configService.get("app.port");
    const apiPrefix = configService.get("app.apiPrefix");

    // An app's MCP endpoint (@nestjs/mcp) is served at /mcp, next to /health
    app.setGlobalPrefix(apiPrefix, {
      exclude: ["/health", "/mcp"],
    });

    // PARSE HTTP REQUESTS
    app.useBodyParser("urlencoded", { limit: "50mb", extended: true });
    app.useBodyParser("json", { limit: "10mb" });
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );

    // SECURITY
    setupAppSecurity(app);
    logger.log("Security is enabled");

    // Exit after Nest finishes cleanup, even if the worker also handles SIGTERM.
    app.enableShutdownHooks([], { useProcessExit: true });

    // Register the proxy's IP address (load balancer or reverse proxy)
    app.set("trust proxy", (ip: string) => TRUSTED_IPS.includes(ip));
    logger.log("Trusted IPs are set");

    // Enable Swagger UI
    if (env !== Environment.Production) {
      setupAppSwagger(app);
      logger.log("Swagger is enabled");
    }

    logger.debug(`Starting app on port ${port}, env: ${env}`);
    await app.listen(port, "0.0.0.0");
    logger.log(`🚀 Application is running on port ${port}`);

    // Hot Module Replacement
    if (module.hot) {
      module.hot.accept();
      module.hot.dispose(() => app.close());
      logger.log("🔥 Hot Module Replacement enabled");
    }

    return app;
  } catch (error) {
    logger?.error(`Failed to start application, error: ${error}`);
    throw error;
  }
}
