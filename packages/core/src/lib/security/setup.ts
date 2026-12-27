import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import rateLimit from "express-rate-limit";
import helmet from "helmet";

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

  // Limit repeated requests for brute-force attacks. A service that the web app
  // asks for all its users turns it off: they arrive from one address.
  if (configService.get("app.rateLimit") !== false) {
    app.use(
      rateLimit({
        windowMs: 5 * 60 * 1000, // 5 minutes
        max: 1000, // limit each IP to 1000 requests per windowMs
        message:
          "Too many requests from this IP, please try again after 5 minutes",
      }),
    );
  }
}
