import type { Environment } from "@projectx/models";

import { getRequiredServerEnvVar } from "./utils.server";

export const environment = getRequiredServerEnvVar<Environment>("NODE_ENV");
export const sessionSecret = getRequiredServerEnvVar(
  "SESSION_SECRET",
  "MY_SECRET_KEY",
);
export const stripePublishableKey = getRequiredServerEnvVar(
  "STRIPE_PUBLISHABLE_KEY",
);
export const authAPIUrl = getRequiredServerEnvVar(
  "AUTH_API_URL",
  "http://localhost:8081",
);
export const orderAPIUrl = getRequiredServerEnvVar(
  "ORDER_API_URL",
  "http://localhost:8082",
);
export const productAPIUrl = getRequiredServerEnvVar(
  "PRODUCT_API_URL",
  "http://localhost:8083",
);
/** Optional: without it, text searches use the product service */
export const searchAPIUrl = process.env.SEARCH_API_URL;
/** Additional opt-in for product links. Applies only to semantic searches. */
export const pageSearch = process.env.SEARCH_PAGE_ENABLED?.trim() === "true";
/** Search by photo and similar products. The search service reads the same flag. */
export const semanticSearch =
  !!searchAPIUrl && process.env.SEARCH_SEMANTIC_ENABLED?.trim() === "true";

/** Resolve the public bucket once for both the image URLs and the CSP. */
function publicBucket(value: string | undefined) {
  if (!value || /[?#\\\s]/.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.username || url.password) return;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!loopback && !/^[a-z0-9.-]+$/.test(url.hostname)) return;
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
    return;
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url;
}

export const publicImageBucket = publicBucket(process.env.S3_PUBLIC_URL);
