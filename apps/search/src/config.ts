export class ConfigurationError extends Error {}

export function requireEnv(env: NodeJS.ProcessEnv, key: string) {
  const value = env[key]?.trim();
  if (!value) throw new ConfigurationError(`Missing ${key}`);
  return value;
}

export type HttpConfig = {
  port: number;
  environment: string | undefined;
  logLevel: string;
  /** Signs the paging cursors */
  cursorSecret: string;
};

/** What text search needs. A missing or invalid value stops the process. */
export function httpConfig(env: NodeJS.ProcessEnv): HttpConfig {
  requireEnv(env, "DATABASE_URL");
  const cursorSecret = requireEnv(env, "SEARCH_CURSOR_SECRET");
  if (cursorSecret.length < 32)
    throw new ConfigurationError(
      "SEARCH_CURSOR_SECRET must have at least 32 characters",
    );
  const port = Number(env.SEARCH_PORT || 8084);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new ConfigurationError("Invalid SEARCH_PORT");
  return {
    port,
    environment: env.NODE_ENV,
    logLevel: env.LOG_LEVEL ?? "info",
    cursorSecret,
  };
}
