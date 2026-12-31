import { ConfigService } from "@nestjs/config";
import type { OrderWorkflowData } from "@projectx/core";
import type { OrderRepositoryService, PrismaService } from "@projectx/db";
import { OrderStatus } from "@projectx/models";
import type { StripeService } from "@projectx/payment";
import { OrderService } from "./order.service";

const pending = {
  id: 2,
  userId: 5,
  referenceId: "ref",
  totalPrice: 25,
  status: "Pending",
};
const data = {
  user: { id: 5 },
  order: { referenceId: "ref" },
} as OrderWorkflowData;

function arrange() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 2 }]),
    order: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(),
    },
    payment: { create: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    order: tx.order,
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const stripe = {
    createPaymentIntent: jest
      .fn()
      .mockResolvedValue({ id: "pi", client_secret: "secret" }),
    getPaymentIntent: jest.fn(),
    cancelPaymentIntent: jest.fn(),
  };
  const orders = {
    createOrder: jest.fn().mockResolvedValue(pending),
    closeUnattachedOrder: jest.fn().mockResolvedValue(true),
    getOrderByReferenceId: jest.fn(),
  };
  const service = new OrderService(
    stripe as unknown as StripeService,
    orders as unknown as OrderRepositoryService,
    prisma as unknown as PrismaService,
    new ConfigService({ app: { shippingCost: 6.25 } }),
  );
  return { service, tx, stripe, orders, prisma };
}

describe("payment recovery", () => {
  it("applies the configured shipping fee before the repository calculates the total", async () => {
    const { service, orders } = arrange();
    await service.createOrder(data);
    expect(orders.createOrder).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ shippingCost: 6.25 }),
      undefined,
    );
  });

  it.each([
    ["Confirmed", "Completed"],
    ["Failed", "Failed"],
    ["Cancelled", "Failed"],
  ] as const)("rolls back %s if the payment write fails", async (status, payment) => {
    const { service, tx, prisma } = arrange();
    tx.payment.update.mockRejectedValueOnce(new Error("DB down"));
    const report = () =>
      status === "Confirmed"
        ? service.reportPaymentConfirmed(2)
        : service.reportPaymentFailed(
            2,
            status === "Cancelled" ? OrderStatus.Cancelled : OrderStatus.Failed,
          );
    await expect(report()).rejects.toThrow("DB down");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 2, status: "Pending" },
      data: { status },
    });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { orderId: 2, status: { in: ["Pending", payment] } },
      data: { status: payment },
    });
    await expect(report()).resolves.toBeUndefined();
  });

  it("does not roll back fulfillment if the acknowledgement is lost", async () => {
    const { service, tx } = arrange();
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    tx.order.findUnique.mockResolvedValue({
      status: "Shipped",
      payment: { status: "Completed" },
    });
    await service.reportPaymentConfirmed(2);
    await expect(service.reportPaymentFailed(2)).rejects.toThrow(
      "Conflicting order",
    );
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it("closes an insert committed after the setup deadline before calling Stripe", async () => {
    const { service, orders, stripe } = arrange();
    await expect(service.createOrder(data, 1)).rejects.toThrow(
      "Payment setup expired",
    );
    expect(orders.closeUnattachedOrder).toHaveBeenCalledWith(
      5,
      "ref",
      "Failed",
    );
    expect(stripe.createPaymentIntent).not.toHaveBeenCalled();
  });

  it("preserves an admin cancellation that won the cleanup race", async () => {
    const { service, tx, stripe, orders } = arrange();
    orders.closeUnattachedOrder.mockResolvedValueOnce(false);
    orders.getOrderByReferenceId.mockResolvedValue({
      ...pending,
      status: "Cancelled",
    });
    await expect(service.resolveFailedSetup(5, "ref")).resolves.toEqual({
      orderId: 2,
      status: "Cancelled",
    });
    expect(stripe.getPaymentIntent).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it("bounds setup, reuses the reference and refuses to attach after cleanup", async () => {
    const { service, tx, stripe } = arrange();
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.createOrder(data)).rejects.toThrow("Checkout closed");
    expect(stripe.createPaymentIntent).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2500 }),
      "ref",
      { timeout: 2000, maxNetworkRetries: 0 },
    );
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it("retrieves the existing intent on retry without creating another", async () => {
    const { service, tx, stripe, orders } = arrange();
    orders.createOrder.mockResolvedValue({
      ...pending,
      payment: { transactionId: "pi" },
    });
    stripe.getPaymentIntent.mockResolvedValue({ client_secret: "secret" });
    await expect(service.createOrder(data)).resolves.toMatchObject({
      clientSecret: "secret",
    });
    expect(stripe.createPaymentIntent).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it("closes an unattached order without calling the provider again", async () => {
    const { service, tx, stripe, orders } = arrange();
    stripe.createPaymentIntent.mockRejectedValue(new Error("unavailable"));
    await expect(service.createOrder(data)).rejects.toThrow("unavailable");
    orders.getOrderByReferenceId.mockResolvedValue({
      ...pending,
      status: "Failed",
    });
    await expect(service.resolveFailedSetup(5, "ref")).resolves.toEqual({
      orderId: 2,
      status: "Failed",
    });
    expect(orders.closeUnattachedOrder).toHaveBeenCalledWith(
      5,
      "ref",
      "Failed",
    );
    expect(stripe.getPaymentIntent).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it("reconciles an attached intent after a timeout even if it is processing", async () => {
    const { service, tx, stripe, orders } = arrange();
    orders.closeUnattachedOrder.mockResolvedValue(false);
    orders.getOrderByReferenceId.mockResolvedValue({
      ...pending,
      payment: { transactionId: "pi" },
    });
    stripe.getPaymentIntent
      .mockResolvedValueOnce({ status: "processing" })
      .mockResolvedValueOnce({ status: "succeeded" });
    await expect(service.resolveFailedSetup(5, "ref")).rejects.toThrow(
      "still processing",
    );
    await expect(service.resolveFailedSetup(5, "ref")).resolves.toEqual({
      orderId: 2,
      status: "Confirmed",
    });
    expect(stripe.cancelPaymentIntent).not.toHaveBeenCalled();
    expect(tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "Completed" } }),
    );
  });

  it("allows cancellation when a payment is missing but protects a completed one", async () => {
    const { service, tx } = arrange();
    tx.order.findUnique
      .mockResolvedValueOnce({ ...pending, payment: null })
      .mockResolvedValueOnce({ ...pending, payment: { status: "Completed" } });
    await expect(service.getPendingOrder(2)).resolves.toMatchObject({
      payment: null,
    });
    await expect(service.getPendingOrder(2)).rejects.toThrow(
      "Only pending orders",
    );
  });
});
