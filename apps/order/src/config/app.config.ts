import { registerAs } from "@nestjs/config";

export default registerAs("app", () => ({
  port: Number(process.env.ORDER_PORT) || 8082,
  environment: process.env.NODE_ENV,
  apiPrefix: "order",
  shippingCost: Number(process.env.ORDER_SHIPPING_USD ?? "10"),
  trustedVisitorProxies:
    process.env.TRUSTED_VISITOR_PROXIES?.split(",")
      .map((host) => host.trim())
      .filter(Boolean) ?? [],
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",") ?? [],
  logLevel: process.env.LOG_LEVEL ?? "info",
  jwtSecret: process.env.JWT_SECRET,
}));
