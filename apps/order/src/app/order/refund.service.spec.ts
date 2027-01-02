import {
  BadRequestException,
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
    getRefund: jest.fn().mockResolvedValue(refund),
    findFullRefund: jest.fn(),
  };
  const service = new RefundService(
    db as unknown as PrismaService,
    stripe as unknown as StripeService,
  );
  return { service, stripe, order, payment, update };
}

const event = (object: object = refund, type = "refund.updated") =>
  ({ type, data: { object } }) as StripeRefundEvent;

describe("Full refunds", () => {
  it("only finds refunds of the last day", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-02T12:00:00Z") });
    try {
      const found = { referenceId: "ref", refundId: "re_test" };
      const findFirst = jest.fn().mockResolvedValue({ order: found });
      const service = new RefundService(
        { payment: { findFirst } } as unknown as PrismaService,
        {} as StripeService,
      );
      expect(await service.findRecent({ orderId: 8 })).toEqual(found);
      expect(findFirst.mock.calls[0][0].where).toEqual({
        orderId: 8,
        provider: "Stripe",
        status: "Refunded",
        updatedAt: { gte: new Date("2027-01-01T12:00:00Z") },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("records a late failure for the settled refund without reopening the order", async () => {
    const { service, stripe, payment, order, update } = fixture();
    await service.request(8);
    expect(payment.status).toBe("Refunded");
    const failed = { ...refund, status: "failed" };
    const unrelated = { ...failed, id: "re_other" };
    stripe.getRefund.mockResolvedValueOnce(unrelated);
    await service.onEvent(event(unrelated, "refund.failed"));
    expect(payment.status).toBe("Refunded");

    stripe.getRefund.mockResolvedValue(failed);
    await service.onEvent(event(failed, "refund.failed"));
    expect(payment.status).toBe("RefundFailed");
    const writes = update.mock.calls.length;
    await service.onEvent(event(failed, "refund.failed"));
    stripe.getRefund.mockResolvedValue(refund);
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
    stripe.findFullRefund.mockResolvedValueOnce(refund);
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
    await service.onEvent(event());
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
    stripe.getRefund.mockResolvedValueOnce({ ...refund, status: "failed" });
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
    stripe.findFullRefund.mockResolvedValueOnce(refund);
    await service.onEvent(
      event(
        {
          ...refund,
          object: "charge",
          refunded: true,
          payment_intent: { id: "pi_test" },
        },
        "charge.refunded",
      ),
    );
    await service.onEvent(event());
    expect(order.status).toBe("Cancelled");
    expect(update).toHaveBeenCalledTimes(1);
    expect(stripe.refundPaymentIntent).not.toHaveBeenCalled();
  });

  it("never turns partial refunds or shipped returns into cancellations", async () => {
    const { service, stripe, order, update } = fixture();
    await service.onEvent(event({ ...refund, amount: 1000 }));
    await service.onEvent(
      event(
        { ...refund, object: "charge", refunded: false },
        "charge.refunded",
      ),
    );
    expect(stripe.getRefund).not.toHaveBeenCalled();
    expect(stripe.findFullRefund).not.toHaveBeenCalled();
    order.status = "Shipped";
    await service.onEvent(event());
    expect(update).not.toHaveBeenCalled();
  });

  it("requests redelivery while the original payment is settling", async () => {
    const { service, order } = fixture();
    order.status = "Pending";
    await expect(service.onEvent(event())).rejects.toThrow(
      "Payment not settled",
    );
    order.status = "Confirmed";
    await service.onEvent(event());
    expect(order.status).toBe("Cancelled");
  });
});
