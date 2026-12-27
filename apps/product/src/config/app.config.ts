import { registerAs } from "@nestjs/config";

export default registerAs("app", () => ({
  port: Number(process.env.PRODUCT_PORT) || 8083,
  environment: process.env.NODE_ENV,
  apiPrefix: "product",
  // The web app asks for every visitor from one address, so this limit stops
  // them all together. Turn it off only behind a gateway that limits each one.
  rateLimit: process.env.PRODUCT_RATE_LIMIT !== "false",
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",") ?? [],
  logLevel: process.env.LOG_LEVEL ?? "info",
  jwtSecret: process.env.JWT_SECRET,
}));
