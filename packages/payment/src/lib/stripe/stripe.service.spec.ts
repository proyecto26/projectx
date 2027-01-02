import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { StripeService } from "./stripe.service";

function serviceWith(retrieve: () => Promise<unknown>) {
  const service = Object.create(StripeService.prototype) as StripeService;
  Object.assign(service, {
    stripe: { charges: { retrieve: vi.fn(retrieve) } },
  });
  return service;
}

it("passes the checkout budget to Stripe alongside the idempotency key", async () => {
  const service = Object.create(StripeService.prototype) as StripeService;
  const paymentIntents = { create: vi.fn(), retrieve: vi.fn() };
  Object.assign(service, { stripe: { paymentIntents } });
  const budget = { timeout: 2000, maxNetworkRetries: 0 };
  await service.createPaymentIntent(
    { currency: "usd", amount: 200 },
    "ref",
    budget,
  );
  await service.getPaymentIntent("pi", budget);
  expect(paymentIntents.create).toHaveBeenCalledWith(
    expect.objectContaining({ amount: 200 }),
    { ...budget, idempotencyKey: "ref" },
  );
  expect(paymentIntents.retrieve).toHaveBeenCalledWith(
    "pi",
    { expand: ["payment_method"] },
    budget,
  );
});

const failedIntent = (charge?: string, decline_code = "generic_decline") =>
  ({
    last_payment_error: { code: "card_declined", decline_code, charge },
  }) as never;

describe("StripeService.describePaymentFailure", () => {
  it("ends the order when Radar blocked a generic decline", async () => {
    const service = serviceWith(async () => ({
      outcome: { type: "blocked", reason: "highest_risk_level" },
    }));
    await expect(
      service.describePaymentFailure(failedIntent("ch_1")),
    ).resolves.toEqual({
      attempt: "ch_1",
      reason: "declined",
      retryable: false,
    });
  });

  it("lets the customer retry an issuer decline", async () => {
    const service = serviceWith(async () => ({
      outcome: { type: "issuer_declined", reason: "insufficient_funds" },
    }));
    await expect(
      service.describePaymentFailure(
        failedIntent("ch_1", "insufficient_funds"),
      ),
    ).resolves.toEqual({
      attempt: "ch_1",
      reason: "insufficient_funds",
      retryable: true,
    });
  });

  it("fails instead of guessing when the charge can't be read", async () => {
    const service = serviceWith(async () => {
      throw new Error("Stripe down");
    });
    await expect(
      service.describePaymentFailure(failedIntent("ch_1")),
    ).rejects.toThrow("Stripe down");
  });

  it("classifies a failure without a charge from its code", async () => {
    const retrieve = vi.fn();
    const service = serviceWith(retrieve);
    await expect(
      service.describePaymentFailure({
        last_payment_error: { code: "payment_intent_authentication_failure" },
      } as never),
    ).resolves.toEqual({
      attempt: undefined,
      reason: "authentication_failed",
      retryable: true,
    });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("has nothing to say without a failure", async () => {
    const service = serviceWith(async () => ({}));
    await expect(
      service.describePaymentFailure({ last_payment_error: null } as never),
    ).resolves.toBeUndefined();
  });
});

it("sends the full captured amount and the same idempotency key on retry", async () => {
  const service = Object.create(StripeService.prototype) as StripeService;
  const create = vi.fn();
  Object.assign(service, { stripe: { refunds: { create } } });
  await service.refundPaymentIntent("pi_test", 3245, "request");
  await service.refundPaymentIntent("pi_test", 3245, "request");
  expect(create.mock.calls[0]).toEqual([
    {
      payment_intent: "pi_test",
      amount: 3245,
      metadata: { refundRequestId: "request" },
    },
    { idempotencyKey: "refund:request", timeout: 4000, maxNetworkRetries: 0 },
  ]);
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
});

it("reads every page of a payment's refunds", async () => {
  const pages = [
    { data: [{ id: "re_3" }, { id: "re_2" }], has_more: true },
    { data: [{ id: "re_1" }], has_more: false },
  ];
  const fetch = vi.fn(async (_url: string | URL | Request) =>
    Response.json({ object: "list", url: "/v1/refunds", ...pages.shift() }),
  );
  const service = Object.create(StripeService.prototype) as StripeService;
  Object.assign(service, {
    stripe: new Stripe("sk_test", {
      httpClient: Stripe.createFetchHttpClient(fetch),
    }),
  });
  const refunds = await service.listRefunds("pi_test");
  expect(refunds.map(({ id }) => id)).toEqual(["re_3", "re_2", "re_1"]);
  const queries = fetch.mock.calls.map(
    ([url]) => new URL(String(url)).searchParams,
  );
  expect(queries.map((query) => query.get("payment_intent"))).toEqual([
    "pi_test",
    "pi_test",
  ]);
  expect(queries[1].get("starting_after")).toBe("re_2");
});
