import { isIP } from "node:net";

export class ConfigurationError extends Error {}

export function requireEnv(env: NodeJS.ProcessEnv, key: string) {
  const value = env[key]?.trim();
  if (!value) throw new ConfigurationError(`Missing ${key}`);
  return value;
}

/** Optional: the id only exists once the embedding services registered it */
export function profileIdOf(env: NodeJS.ProcessEnv): number | undefined {
  const id = env.SEARCH_PROFILE_ID?.trim();
  if (!id) return undefined;
  if (!/^[1-9][0-9]*$/.test(id) || Number(id) > 2147483647)
    throw new ConfigurationError("Invalid SEARCH_PROFILE_ID");
  return Number(id);
}

export function requireUrl(env: NodeJS.ProcessEnv, key: string) {
  const url = requireEnv(env, key);
  if (!URL.canParse(url)) throw new ConfigurationError(`Invalid ${key}`);
  return url;
}

/** Where query vectors come from */
export type SemanticConfig = {
  embedTextUrl: string;
  embedImageUrl: string;
  profileId: number | undefined;
};

/** Null while SEARCH_SEMANTIC_ENABLED is off, its default */
function semanticConfig(env: NodeJS.ProcessEnv): SemanticConfig | null {
  const enabled = env.SEARCH_SEMANTIC_ENABLED?.trim() || "false";
  if (enabled === "false") return null;
  if (enabled !== "true")
    throw new ConfigurationError("Invalid SEARCH_SEMANTIC_ENABLED");
  return {
    embedTextUrl: requireUrl(env, "EMBED_TEXT_URL"),
    embedImageUrl: requireUrl(env, "EMBED_IMAGE_URL"),
    profileId: profileIdOf(env),
  };
}

/** Explicit public DNS names only. Indexing wildcards do not apply to shopper input. */
function pageHosts(env: NodeJS.ProcessEnv, key: string) {
  const hosts = requireEnv(env, key)
    .split(",")
    .map((host) => host.trim().toLowerCase());
  for (const host of hosts) {
    const labels = host.split(".");
    if (
      host.length > 253 ||
      labels.length < 2 ||
      labels.some(
        (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      ) ||
      isIP(host) ||
      URL.parse(`https://${host}`)?.hostname !== host
    )
      throw new ConfigurationError(`Invalid ${key}`);
  }
  return [...new Set(hosts)];
}

function pageSearchConfig(
  env: NodeJS.ProcessEnv,
  semantic: SemanticConfig | null,
) {
  const enabled = env.SEARCH_PAGE_ENABLED?.trim() || "false";
  if (enabled === "false") return undefined;
  if (enabled !== "true")
    throw new ConfigurationError("Invalid SEARCH_PAGE_ENABLED");
  if (!semantic)
    throw new ConfigurationError(
      "SEARCH_PAGE_ENABLED requires SEARCH_SEMANTIC_ENABLED",
    );
  return {
    pageHosts: pageHosts(env, "SEARCH_PAGE_HOSTS"),
    imageHosts: pageHosts(env, "SEARCH_PAGE_IMAGE_HOSTS"),
  };
}

export type HttpConfig = {
  port: number;
  environment: string | undefined;
  logLevel: string;
  /** Signs the paging cursors */
  cursorSecret: string;
  semantic: SemanticConfig | null;
  pageSearch?: { pageHosts: readonly string[]; imageHosts: readonly string[] };
};

/** What the HTTP API needs. A missing or invalid value stops the process. */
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
  const semantic = semanticConfig(env);
  return {
    port,
    environment: env.NODE_ENV,
    logLevel: env.LOG_LEVEL ?? "info",
    cursorSecret,
    semantic,
    pageSearch: pageSearchConfig(env, semantic),
  };
}
