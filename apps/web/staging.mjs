// HTTPS terminates upstream. The internal HTTP server sees a different
// scheme, so allow only the configured public hostname for forwarded actions.
export * from "./build/server/index.js";

const host = process.env.STAGING_WEB_HOST;
if (
  !host ||
  !/^[a-z0-9.-]+$/.test(host) ||
  new URL(`https://${host}`).hostname !== host
) {
  throw new Error("Set STAGING_WEB_HOST to one lowercase public hostname");
}

export const allowedActionOrigins = [host];

if (
  !/^pk_test_[a-zA-Z0-9]{16,}$/.test(process.env.STRIPE_PUBLISHABLE_KEY ?? "")
) {
  throw new Error("Mobile QA requires a Stripe test publishable key");
}
