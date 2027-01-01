import { validateConfiguration } from "@projectx/core";

import { EnvironmentVariables } from "./env.config";

const env = (overrides: Record<string, unknown> = {}) => ({
  NODE_ENV: "development",
  ORDER_PORT: 8082,
  JWT_SECRET: "secret",
  STRIPE_SECRET_KEY: "sk_test_123",
  STRIPE_WEBHOOK_SECRET: "whsec_123",
  RESEND_API_KEY: "re_test",
  ...overrides,
});

const validate = (overrides?: Record<string, unknown>) => () =>
  validateConfiguration(env(overrides), EnvironmentVariables);

describe("order environment", () => {
  it("accepts a Stripe test key", () => {
    expect(validate()).not.toThrow();
  });

  it("refuses a live key by default", () => {
    expect(validate({ STRIPE_SECRET_KEY: "sk_live_123" })).toThrow(
      /noLiveKeyWithoutAllowLivePayments/,
    );
  });

  it("accepts a live key when live payments are allowed", () => {
    expect(
      validate({
        STRIPE_SECRET_KEY: "sk_live_123",
        ALLOW_LIVE_PAYMENTS: "true",
      }),
    ).not.toThrow();
  });

  it.each(["0", "10", "6.25"])("allows a flat shipping fee of %s", (amount) => {
    expect(validate({ ORDER_SHIPPING_USD: amount })).not.toThrow();
  });

  it.each([
    "",
    "-2",
    "NaN",
    "4.567",
    "1e3",
  ])("rejects an invalid shipping fee %s", (amount) => {
    expect(validate({ ORDER_SHIPPING_USD: amount })).toThrow(
      "ORDER_SHIPPING_USD",
    );
  });

  it.each([
    "",
    " ",
    "https://shop.example",
    "https://shop.example/",
    "http://localhost:3000",
  ])("accepts '%s' as the order email origin", (origin) => {
    expect(validate({ ORDER_EMAIL_ORIGIN: origin })).not.toThrow();
  });

  it.each([
    "shop.example",
    "http://shop.example",
    "https://shop.example/orders",
    "https://shop.example?from=email",
    "https://user:secret@shop.example",
  ])("refuses to start with %s as the order email origin", (origin) => {
    expect(validate({ ORDER_EMAIL_ORIGIN: origin })).toThrow(
      /ORDER_EMAIL_ORIGIN.*mustBeTheStorefrontOrigin/s,
    );
  });

  it("refuses an order email origin that differs from the store", async () => {
    process.env.STORE_ORIGIN = "https://shop.example";
    try {
      await jest.isolateModulesAsync(async () => {
        const { orderEmailOrigin } = await import("./order-email-origin");
        expect(orderEmailOrigin("https://shop.example")).toBeDefined();
        expect(orderEmailOrigin("https://other.example")).toBeUndefined();
      });
    } finally {
      delete process.env.STORE_ORIGIN;
    }
  });
});
