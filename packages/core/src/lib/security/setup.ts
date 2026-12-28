import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { visitorKey } from "./visitor";

export function setupAppSecurity(app: INestApplication): void {
  const configService = app.get(ConfigService);
  const allowedOrigins = new Set(
    configService
      .get<string[]>("app.allowedOrigins")
      ?.map((value) => value.trim()),
  );
  const development = configService.get("app.environment") === "development";

  // Set security-related HTTP headers
  app.use(helmet());

  // Enable Cross-origin resource sharing for a list of domains
  app.enableCors({
    origin: (
      origin: string,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (
        !origin ||
        allowedOrigins.has(origin) ||
        (development &&
          /^http:[/][/](?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin))
      )
        callback(null, true);
      else callback(new ForbiddenException("Origin not allowed"));
    },
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    allowedHeaders: [
      "Origin",
      "X-Requested-With",
      "Content-Type",
      "Accept",
      "Authorization",
    ],
    credentials: true,
  });

  if (configService.get("app.rateLimit") !== false) {
    const proxies = configService.get<string[]>("app.trustedVisitorProxies");
    const limits = {
      windowMs: 5 * 60 * 1000,
      message:
        "Too many requests from this IP, please try again after 5 minutes",
      ...(proxies && { keyGenerator: visitorKey(proxies) }),
    };
    app.use(rateLimit({ ...limits, limit: 1000 }));

    // Requesting a new code must not spend the budget for entering it.
    if (configService.get("app.apiPrefix") === "auth") {
      for (const path of ["/auth/login", "/auth/verify-code"]) {
        app.use(
          path,
          rateLimit({
            ...limits,
            limit: 10,
            skip: (request) => request.method !== "POST",
          }),
        );
      }
    }
  }
}
