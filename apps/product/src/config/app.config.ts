import { registerAs } from "@nestjs/config";

export default registerAs("app", () => ({
  port: Number(process.env.PRODUCT_PORT) || 8083,
  environment: process.env.NODE_ENV,
  apiPrefix: "product",
  // Read-only. The web app asks for every visitor from one address, so a limit
  // by address would stop them all together. The gateway limits each visitor.
  rateLimit: false,
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",") ?? [],
  logLevel: process.env.LOG_LEVEL ?? "info",
  jwtSecret: process.env.JWT_SECRET,
}));
