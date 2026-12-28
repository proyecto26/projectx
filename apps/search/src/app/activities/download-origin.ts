import { lookup } from "node:dns";
import type { IncomingMessage } from "node:http";
import { get } from "node:https";
import { BlockList, isIPv4, type LookupFunction } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import {
  BLOB_READ_TIMEOUT_MS,
  MAX_BLOB_BYTES,
} from "@projectx/embeddings/ingestion";
import { ConfigurationError } from "../../config";

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const excluded = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  excluded.addSubnet(network, prefix);

export class OriginError extends Error {
  constructor(
    readonly code:
      | "origin_denied"
      | "fetch_timeout"
      | "too_large"
      | "fetch_failed",
  ) {
    super(code);
    this.name = "OriginError";
  }
}

// Validate inside the socket lookup so the connection uses the checked address.
// HTTPS still verifies the certificate against the original hostname.
const publicLookup: LookupFunction = (host, _options, done) => {
  lookup(host, { all: true, family: 4 }, (error, answers) => {
    if (error || !answers[0])
      return done(new OriginError("fetch_failed"), "", 4);
    if (
      answers.some(({ address }) => !isIPv4(address) || excluded.check(address))
    )
      return done(new OriginError("origin_denied"), "", 4);
    done(null, answers[0].address, 4);
  });
};

function open(url: URL, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        family: 4,
        lookup: publicLookup,
        signal,
        headers: { "accept-encoding": "identity" },
      },
      resolve,
    ).on("error", reject);
  });
}

// "*.example.com" covers every subdomain and not example.com itself.
export function hostMatcher(hostnames: readonly string[]) {
  const exact = new Set<string>();
  const suffixes: string[] = [];
  for (const entry of hostnames) {
    const host = entry.trim().toLowerCase();
    if (!host.includes("*")) exact.add(host);
    else if (/^\*(\.[a-z0-9-]+){2,}$/.test(host)) suffixes.push(host.slice(1));
    else throw new ConfigurationError(`Invalid origin host wildcard: ${host}`);
  }
  return (host: string) =>
    exact.has(host) || suffixes.some((suffix) => host.endsWith(suffix));
}

/** One deadline covers all redirects and any follow-up image request. */
export async function withOriginDeadline<T>(
  cancellation: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  cancellation.throwIfAborted();
  const timeout = AbortSignal.timeout(BLOB_READ_TIMEOUT_MS);
  const signal = AbortSignal.any([timeout, cancellation]);
  try {
    const result = await read(signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    cancellation.throwIfAborted();
    if (timeout.aborted) throw new OriginError("fetch_timeout");
    throw error;
  }
}

/** The final URL is private. Use it to resolve relative links, never log it. */
export function createOriginReader(
  hostnames: readonly string[],
  {
    maxBytes,
    contentTypes,
    pauseMs,
  }: {
    maxBytes: number;
    contentTypes?: readonly string[];
    pauseMs?: number;
  },
) {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > MAX_BLOB_BYTES
  )
    throw new ConfigurationError("Invalid origin byte limit");
  const isAllowed = hostMatcher(hostnames);
  function approve(location: string, base?: URL) {
    const url = URL.parse(location, base);
    if (
      !url ||
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !isAllowed(url.hostname) ||
      isIPv4(url.hostname) ||
      url.hostname.startsWith("[") ||
      !url.hostname.includes(".") ||
      url.hostname.split(".").includes("")
    )
      throw new OriginError("origin_denied");
    return url;
  }
  return async (origin: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    let url = approve(origin);
    let response: IncomingMessage | undefined;
    try {
      for (let redirects = 0; ; redirects++) {
        signal.throwIfAborted();
        if (pauseMs) await delay(pauseMs, undefined, { signal });
        response = await open(url, signal);
        if (!REDIRECT_STATUSES.has(response.statusCode ?? 0)) break;
        // Redirect bodies are dropped unread, so only the final response uses the byte budget.
        response.destroy();
        const { location } = response.headers;
        if (!location || redirects === MAX_REDIRECTS)
          throw new OriginError("fetch_failed");
        url = approve(location, url);
      }
      // Never decode compressed responses outside the byte budget.
      if (response.statusCode !== 200) throw new OriginError("fetch_failed");
      const encoding = response.headers["content-encoding"];
      if (encoding && encoding !== "identity")
        throw new OriginError("origin_denied");
      const contentType =
        response.headers["content-type"]
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase() ?? "";
      if (contentTypes && !contentTypes.includes(contentType))
        throw new OriginError("origin_denied");
      if (Number(response.headers["content-length"]) > maxBytes)
        throw new OriginError("too_large");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > maxBytes) throw new OriginError("too_large");
        chunks.push(chunk);
      }
      signal.throwIfAborted();
      if (!response.complete || !size) throw new OriginError("fetch_failed");
      return { bytes: Buffer.concat(chunks, size), url, contentType };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof OriginError) throw error;
      throw new OriginError("fetch_failed");
    } finally {
      response?.destroy();
    }
  };
}

export function createOriginDownloader(hostnames: readonly string[]) {
  const read = createOriginReader(hostnames, { maxBytes: MAX_BLOB_BYTES });
  return (origin: string, cancellation: AbortSignal): Promise<Uint8Array> =>
    withOriginDeadline(
      cancellation,
      async (signal) => (await read(origin, signal)).bytes,
    );
}
