import { registerAs } from "@nestjs/config";

export default registerAs("app", () => ({
  apiPrefix: "auth",
  port: Number(process.env.AUTH_PORT) || 8081,
  environment: process.env.NODE_ENV,
  trustedVisitorProxies:
    process.env.TRUSTED_VISITOR_PROXIES?.split(",")
      .map((host) => host.trim())
      .filter(Boolean) ?? [],
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(",") ?? [],
  logLevel: process.env.LOG_LEVEL ?? "info",
  jwtSecret: process.env.JWT_SECRET,
}));
