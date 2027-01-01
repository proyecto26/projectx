import { storeSettings } from "@projectx/email";

/** The storefront origin for order links, or undefined if the value is wrong. */
export function orderEmailOrigin(value: string) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol === "https:" || (local && url.protocol === "http:")) &&
    (!storeSettings.origin || storeSettings.origin === url.origin) &&
    (value === url.origin || value === `${url.origin}/`)
  )
    return url.origin;
}
