import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { PrismaService } from "@projectx/db";
import {
  RefundRejectedError,
  type StripeRefundEvent,
  type StripeService,
} from "@projectx/payment";
import { RefundService } from "./refund.service";

const refund = {
  object: "refund",
  id: "re_test",
  payment_intent: "pi_test",
  currency: "usd",
  amount: 3245,
  status: "succeeded",
};
const first = { ...refund, id: "re_first", amount: 2000 };
const last = { ...refund, id: "re_last", amount: 1245 };

function fixture() {
  const payment = {
    provider: "Stripe",
    transactionId: "pi_test",
    status: "Completed",
    amount: {
      equals: (amount: number) => amount === 32.45,
      greaterThan: () => true,
      toString: () => "32.45",
    },
  };
  const order = {
    id: 8,
    status: "Confirmed",
    totalPrice: 32.45,
    payment,
    refundId: null as string | null,
    refundRequestId: null as string | null,
  };
  const update = jest.fn(({ data: { payment: change, ...fields } }) => {
    Object.assign(order, fields);
    if (change) Object.assign(payment, change.update);
  });
  const tx = {
    $queryRaw: jest.fn(),
    payment: {
      update: jest.fn(({ data }) => Object.assign(payment, data)),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      findUniqueOrThrow: jest.fn().mockResolvedValue(order),
      update,
    },
  };
  const db = {
    $transaction: (work: (db: typeof tx) => unknown) => work(tx),
    order: { updateMany: update },
    payment: {
      findMany: jest.fn().mockResolvedValue([{ orderId: 8, amount: 32.45 }]),
    },
  };
  const stripe = {
    refundPaymentIntent: jest.fn().mockResolvedValue(refund),
    listRefunds: jest.fn().mockResolvedValue([]),
  };
  const recorded = tx.payment.update;
  const service = new RefundService(
    db as unknown as PrismaService,
    stripe as unknown as StripeService,
  );
  return { service, stripe, order, payment, update, recorded };
}

const event = (object: object = refund, type = "refund.updated") =>
  ({ type, data: { object } }) as StripeRefundEvent;
const charge = () =>
  event(
    {
      ...refund,
      object: "charge",
      refunded: true,
      payment_intent: { id: "pi_test" },
    },
    "charge.refunded",
  );

describe("Full refunds", () => {
  it("records a late failure for the settled refund without reopening the order", async () => {
    const { service, stripe, payment, order, update } = fixture();
    await service.request(8);
    expect(payment.status).toBe("Refunded");
    const failed = { ...refund, status: "failed" };
    const unrelated = { ...failed, id: "re_other" };
    stripe.listRefunds.mockResolvedValueOnce([unrelated, refund]);
    await service.onEvent(event(unrelated, "refund.failed"));
    expect(payment.status).toBe("Refunded");

    stripe.listRefunds.mockResolvedValue([failed]);
    await service.onEvent(event(failed, "refund.failed"));
    expect(payment.status).toBe("RefundFailed");
    const writes = update.mock.calls.length;
    await service.onEvent(event(failed, "refund.failed"));
    stripe.listRefunds.mockResolvedValue([refund]);
    await service.onEvent(event());
    expect(update).toHaveBeenCalledTimes(writes);
    expect(payment.status).toBe("RefundFailed");
    expect(order).toMatchObject({ status: "Cancelled", refundId: refund.id });
    await expect(service.request(8)).rejects.toThrow(BadRequestException);
    expect(stripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it("cancels once and makes repeat submissions a read", async () => {
    const { service, stripe, order, payment } = fixture();
    for (let i = 0; i < 2; i++)
      await expect(service.request(8)).resolves.toEqual({ status: "Refunded" });
    expect(stripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
    expect(stripe.refundPaymentIntent).toHaveBeenCalledWith(
      "pi_test",
      3245,
      expect.any(String),
    );
    expect(order.status).toBe("Cancelled");
    expect(payment.status).toBe("Refunded");
  });

  it.each([
    "Pending",
    "Cancelled",
    "Shipped",
    "Delivered",
    "Failed",
  ])("does not refund a %s order", async (status) => {
    const { service, stripe, order } = fixture();
    order.status = status;
    await expect(service.request(8)).rejects.toThrow(BadRequestException);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("preserves the paid order and releases it on an explicit rejection", async () => {
    const { service, stripe, order, payment } = fixture();
    stripe.refundPaymentIntent.mockRejectedValueOnce(new RefundRejectedError());
    await expect(service.request(8)).rejects.toThrow(BadRequestException);
    expect(order).toMatchObject({
      status: "Confirmed",
      refundRequestId: null,
      refundId: null,
    });
    expect(payment.status).toBe("Completed");
  });

  it("cannot start a new refund from a stale status check", async () => {
    const { service, stripe } = fixture();
    await expect(service.request(8, "resume")).rejects.toThrow(
      BadRequestException,
    );
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("releases a failed direct response without relying on metadata", async () => {
    const { service, stripe, order } = fixture();
    stripe.refundPaymentIntent.mockResolvedValueOnce({
      ...refund,
      status: "failed",
    });
    await expect(service.request(8)).rejects.toThrow(BadRequestException);
    expect(order).toMatchObject({
      status: "Confirmed",
      refundRequestId: null,
      refundId: null,
    });
  });

  it("reuses the reserved idempotency key after a transport error", async () => {
    const { service, stripe, order } = fixture();
    stripe.refundPaymentIntent.mockRejectedValueOnce(new Error("timeout"));
    await expect(service.request(8)).rejects.toThrow(
      ServiceUnavailableException,
    );
    const key = order.refundRequestId;
    expect(key).toBeTruthy();
    await service.request(8, "resume");
    expect(
      stripe.refundPaymentIntent.mock.calls.map((args) => args[2]),
    ).toEqual([key, key]);
  });

  it("recovers a lost response without issuing another refund", async () => {
    const { service, stripe } = fixture();
    stripe.refundPaymentIntent.mockRejectedValueOnce(new Error("timeout"));
    await expect(service.request(8)).rejects.toThrow(
      ServiceUnavailableException,
    );
    stripe.listRefunds.mockResolvedValueOnce([refund]);
    await expect(service.request(8)).resolves.toEqual({ status: "Refunded" });
    expect(stripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it("waits for Stripe to confirm a pending refund and ignores a late snapshot", async () => {
    const { service, stripe, order, payment } = fixture();
    const pending = { ...refund, status: "pending" };
    stripe.refundPaymentIntent.mockResolvedValueOnce(pending);
    await expect(service.request(8)).resolves.toEqual({ status: "Pending" });
    expect(order).toMatchObject({ status: "Confirmed", refundId: refund.id });
    expect(payment.status).toBe("Completed");
    stripe.listRefunds.mockResolvedValueOnce([refund]);
    await service.onEvent(event());
    stripe.listRefunds.mockResolvedValueOnce([pending]);
    await service.onEvent(event(pending, "refund.created"));
    expect(order.status).toBe("Cancelled");
    expect(payment.status).toBe("Refunded");
  });

  it("releases a pending refund after a verified failure", async () => {
    const { service, stripe, order, payment } = fixture();
    stripe.refundPaymentIntent.mockResolvedValueOnce({
      ...refund,
      status: "pending",
    });
    await service.request(8);
    stripe.listRefunds.mockResolvedValueOnce([{ ...refund, status: "failed" }]);
    await service.onEvent(event(refund, "refund.failed"));
    expect(order).toMatchObject({
      status: "Confirmed",
      refundRequestId: null,
      refundId: null,
    });
    expect(payment.status).toBe("Completed");
  });

  it("reconciles the same dashboard refund via charge and refund events without metadata", async () => {
    const { service, stripe, order, update } = fixture();
    stripe.listRefunds.mockResolvedValue([refund]);
    await service.onEvent(charge());
    await service.onEvent(event());
    expect(order.status).toBe("Cancelled");
    expect(update).toHaveBeenCalledTimes(1);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("never turns partial refunds or shipped returns into cancellations", async () => {
    const { service, stripe, order, update } = fixture();
    stripe.listRefunds.mockResolvedValue([first]);
    await service.onEvent(event(first));
    await service.onEvent(
      event(
        { ...refund, object: "charge", refunded: false },
        "charge.refunded",
      ),
    );
    expect(update).not.toHaveBeenCalled();
    order.status = "Shipped";
    stripe.listRefunds.mockResolvedValue([refund]);
    await service.onEvent(event());
    expect(update).not.toHaveBeenCalled();
  });

  it("requests redelivery while the original payment is settling", async () => {
    const { service, stripe, order } = fixture();
    stripe.listRefunds.mockResolvedValue([refund]);
    order.status = "Pending";
    await expect(service.onEvent(event())).rejects.toThrow(
      "Payment not settled",
    );
    order.status = "Confirmed";
    await service.onEvent(event());
    expect(order.status).toBe("Cancelled");
  });

  it("cancels an order that Stripe returned in several parts", async () => {
    const { service, stripe, order, payment, update } = fixture();
    stripe.listRefunds.mockResolvedValueOnce([first]);
    await service.onEvent(event(first));
    expect(update).not.toHaveBeenCalled();

    stripe.listRefunds.mockResolvedValue([last, first]);
    await service.onEvent(charge());
    await service.onEvent(event(last));
    await service.onEvent(charge());
    expect(order).toMatchObject({ status: "Cancelled", refundId: last.id });
    expect(payment.status).toBe("Refunded");
    expect(update).toHaveBeenCalledTimes(1);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it.each([
    "start",
    "resume",
  ] as const)("settles the parts on a %s request without a new payout", async (mode) => {
    const { service, stripe, order } = fixture();
    // An older version left the request in progress for these orders.
    if (mode === "resume") order.refundRequestId = "request";
    stripe.listRefunds.mockResolvedValue([last, first]);
    await expect(service.request(8, mode)).resolves.toEqual({
      status: "Refunded",
    });
    expect(order).toMatchObject({ status: "Cancelled", refundRequestId: null });
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("holds the shipment until every part succeeds", async () => {
    const { service, stripe, order, payment } = fixture();
    const pending = { ...first, status: "pending" };
    stripe.listRefunds.mockResolvedValue([last, pending]);
    await service.onEvent(charge());
    expect(order).toMatchObject({ status: "Confirmed", refundId: last.id });
    await expect(service.request(8, "resume")).resolves.toEqual({
      status: "Pending",
    });
    expect(payment.status).toBe("Completed");

    stripe.listRefunds.mockResolvedValue([last, first]);
    await service.onEvent(event(first));
    expect(order.status).toBe("Cancelled");
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("releases the shipment when a pending part fails", async () => {
    const { service, stripe, order, payment } = fixture();
    stripe.listRefunds.mockResolvedValue([
      last,
      { ...first, status: "pending" },
    ]);
    await service.onEvent(charge());
    const failed = { ...first, status: "failed" };
    stripe.listRefunds.mockResolvedValue([last, failed]);
    await service.onEvent(event(failed, "refund.failed"));
    expect(order).toMatchObject({ status: "Confirmed", refundId: null });
    expect(payment.status).toBe("Completed");
  });

  it.each([
    "succeeded",
    "failed",
  ])("holds the shipment for a pending part of the payment until it %s", async (status) => {
    const { service, stripe, order, payment } = fixture();
    const pending = { ...last, status: "pending" };
    stripe.listRefunds.mockResolvedValue([pending]);
    await service.onEvent(event(pending, "refund.created"));
    expect(order).toMatchObject({ status: "Confirmed", refundId: last.id });
    await expect(service.request(8, "resume")).resolves.toEqual({
      status: "Pending",
    });
    expect(order.refundId).toBe(last.id);

    const settled = { ...last, status };
    stripe.listRefunds.mockResolvedValue([settled]);
    await service.onEvent(event(settled));
    await service.onEvent(event(settled));
    expect(order).toMatchObject({
      status: "Confirmed",
      refundId: null,
      refundRequestId: null,
    });
    expect(payment.status).toBe("Completed");
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("holds the shipment when the administrator finds a pending part", async () => {
    const { service, stripe, order } = fixture();
    stripe.listRefunds.mockResolvedValue([{ ...last, status: "pending" }]);
    await expect(service.request(8)).resolves.toEqual({ status: "Pending" });
    expect(order.refundId).toBe(last.id);
    stripe.listRefunds.mockResolvedValue([last]);
    await expect(service.request(8, "resume")).rejects.toThrow(
      ConflictException,
    );
    expect(order).toMatchObject({ refundId: null, refundRequestId: null });
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("records a part that fails later and ignores older lists", async () => {
    const { service, stripe, order, payment } = fixture();
    stripe.listRefunds.mockResolvedValue([last, first]);
    await service.onEvent(charge());
    // This list was read before the last part existed.
    const earlier = { ...refund, id: "re_earlier", status: "failed" };
    stripe.listRefunds.mockResolvedValueOnce([first, earlier]);
    await service.onEvent(event(earlier, "refund.failed"));
    expect(payment.status).toBe("Refunded");

    const failed = { ...first, status: "failed" };
    stripe.listRefunds.mockResolvedValue([last, failed]);
    await service.onEvent(event(failed, "refund.failed"));
    expect(payment.status).toBe("RefundFailed");
    expect(order.status).toBe("Cancelled");
    await expect(service.request(8)).rejects.toThrow(BadRequestException);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("doesn't pay again when Stripe returned only a part", async () => {
    const { service, stripe, order, payment } = fixture();
    stripe.listRefunds.mockResolvedValue([first]);
    await expect(service.request(8)).rejects.toThrow(ConflictException);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
    expect(order).toMatchObject({ status: "Confirmed", refundRequestId: null });
    expect(payment.status).toBe("Completed");
  });

  it("releases an attempt that failed after its response was lost", async () => {
    const { service, stripe, order } = fixture();
    stripe.refundPaymentIntent.mockRejectedValueOnce(new Error("timeout"));
    await expect(service.request(8)).rejects.toThrow(
      ServiceUnavailableException,
    );
    stripe.listRefunds.mockResolvedValue([
      {
        ...refund,
        status: "failed",
        metadata: { refundRequestId: order.refundRequestId },
      },
    ]);
    await expect(service.request(8, "resume")).rejects.toThrow(
      BadRequestException,
    );
    expect(order.refundRequestId).toBeNull();
    expect(stripe.refundPaymentIntent).toHaveBeenCalledTimes(1);
  });

  describe("after a failed refund", () => {
    const failed = { ...refund, status: "failed" };
    const again = { ...refund, id: "re_again" };
    const returned = () => {
      const test = fixture();
      test.order.status = "Cancelled";
      test.order.refundId = refund.id;
      test.payment.status = "RefundFailed";
      return test;
    };

    it("records who repaid the buyer once", async () => {
      const { service, stripe, order, payment, update, recorded } = returned();
      for (const admin of [3, 4])
        await expect(service.recordRepayment(8, admin)).resolves.toEqual({
          status: "Repaid",
        });
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(payment).toMatchObject({
        status: "Repaid",
        repaidBy: 3,
        repaidAt: expect.any(Date),
      });
      // A late event can't change what the administrator recorded.
      stripe.listRefunds.mockResolvedValue([again, failed]);
      await service.onEvent(event(again));
      await service.onEvent(event(failed, "refund.failed"));
      expect(payment.status).toBe("Repaid");
      expect(order.status).toBe("Cancelled");
      expect(update).not.toHaveBeenCalled();
    });

    it.each([
      "Completed",
      "Refunded",
      "Failed",
    ])("doesn't record a repayment for a %s payment", async (status) => {
      const { service, payment, recorded } = returned();
      payment.status = status;
      await expect(service.recordRepayment(8, 3)).rejects.toThrow(
        BadRequestException,
      );
      expect(recorded).not.toHaveBeenCalled();
    });

    it("accepts a newer full refund from Stripe", async () => {
      const { service, stripe, order, payment, update } = returned();
      const pending = { ...again, status: "pending" };
      stripe.listRefunds.mockResolvedValueOnce([pending, failed]);
      await service.onEvent(event(pending, "refund.created"));
      expect(payment.status).toBe("RefundFailed");

      stripe.listRefunds.mockResolvedValue([again, failed]);
      await service.onEvent(event(again));
      await service.onEvent(event(again));
      expect(payment.status).toBe("Refunded");
      expect(order).toMatchObject({ status: "Cancelled", refundId: again.id });
      expect(update).toHaveBeenCalledTimes(1);
      expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
    });

    it("ignores a list from before the last refund", async () => {
      const { service, stripe, order, payment, update } = returned();
      order.refundId = again.id;
      stripe.listRefunds.mockResolvedValue([refund]);
      await service.onEvent(event());
      expect(payment.status).toBe("RefundFailed");
      expect(update).not.toHaveBeenCalled();
    });
  });
});
