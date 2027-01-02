import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PrismaService } from "@projectx/db";
import {
  RefundRejectedError,
  type StripeRefund,
  type StripeRefundEvent,
  StripeService,
} from "@projectx/payment";

const cents = (amount: unknown) => Math.round(Number(amount) * 100);
const intentId = (value: StripeRefund["payment_intent"]) =>
  typeof value === "string" ? value : value?.id;

@Injectable()
export class RefundService {
  constructor(
    private readonly db: PrismaService,
    private readonly stripe: StripeService,
  ) {}

  /**
   * The refunded order, if that happened in the last day. Stripe can send
   * events about a refund for days, and the buyer was told by then.
   */
  async findRecent(where: { orderId: number } | { transactionId: string }) {
    const payment = await this.db.payment.findFirst({
      where: {
        ...where,
        provider: "Stripe",
        status: "Refunded",
        updatedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      select: { order: { select: { referenceId: true, refundId: true } } },
    });
    return payment?.order;
  }

  async request(id: number, mode: "start" | "resume" = "start") {
    // Shipment and refund compete for the same row. Commit the reservation
    // before contacting Stripe, including when its response might be lost.
    const order = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "order" WHERE id = ${id} FOR UPDATE`;
      const current = await tx.order.findUnique({
        where: { id },
        include: { payment: true },
      });
      if (!current) throw new NotFoundException("Order not found");
      const { payment } = current;
      if (current.status === "Cancelled" && payment?.status === "Refunded")
        return null;
      if (
        current.status !== "Confirmed" ||
        payment?.status !== "Completed" ||
        payment.provider !== "Stripe" ||
        !payment.transactionId ||
        !payment.amount.equals(current.totalPrice) ||
        !payment.amount.greaterThan(0)
      )
        throw new BadRequestException(
          "Order is not eligible for a full refund",
        );

      if (mode === "resume" && !current.refundRequestId && !current.refundId)
        throw new BadRequestException("No refund in progress");
      const refundRequestId = current.refundRequestId ?? randomUUID();
      if (!current.refundRequestId && !current.refundId)
        await tx.order.update({ where: { id }, data: { refundRequestId } });
      return {
        intent: payment.transactionId,
        amount: cents(payment.amount),
        refundRequestId,
        refundId: current.refundId,
        retry: !!current.refundRequestId,
      };
    });
    if (!order) return { status: "Refunded" };

    const { intent, amount, refundRequestId, refundId } = order;
    let refund: StripeRefund;
    try {
      // Read back a pending refund or recover a lost response even after
      // Stripe's idempotency window has elapsed.
      const existing = refundId
        ? await this.stripe.getRefund(refundId)
        : order.retry
          ? await this.stripe.findFullRefund(intent, amount)
          : undefined;
      refund =
        existing ??
        (await this.stripe.refundPaymentIntent(
          intent,
          amount,
          refundRequestId,
        ));
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        await this.db.order.updateMany({
          where: { id, refundRequestId, refundId: null, status: "Confirmed" },
          data: { refundRequestId: null },
        });
        throw new BadRequestException("Stripe rejected the refund");
      }
      throw new ServiceUnavailableException("Refund status unavailable");
    }
    if (
      intentId(refund.payment_intent) !== intent ||
      refund.amount !== amount ||
      refund.currency !== "usd"
    )
      throw new ServiceUnavailableException(
        "Refund details do not match the payment",
      );
    const status = await this.apply(id, refund, refundRequestId);
    if (status === "Failed")
      throw new BadRequestException("Stripe rejected the refund");
    return { status };
  }

  async onEvent(event: StripeRefundEvent) {
    const object = event.data.object;
    const intent = intentId(object.payment_intent);
    if (!intent || object.currency !== "usd") return;
    if (object.object === "charge" && !object.refunded) return;
    // Dashboard refunds have their own metadata. Resolve the original payment
    // using its PaymentIntent, and never guess if a legacy ID is ambiguous.
    const matches = await this.db.payment.findMany({
      where: { provider: "Stripe", transactionId: intent },
      select: { orderId: true, amount: true },
      take: 2,
    });
    if (matches.length > 1) throw new Error("Ambiguous payment");
    const payment = matches[0];
    if (!payment || cents(payment.amount) !== object.amount) return;
    // Events can be delivered out of order. A charge also reports partial
    // refunds and has no authoritative refund status.
    const refund =
      object.object === "charge"
        ? await this.stripe.findFullRefund(intent, object.amount)
        : await this.stripe.getRefund(object.id);
    if (refund) await this.apply(payment.orderId, refund);
  }

  private async apply(id: number, refund: StripeRefund, attempt?: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "order" WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({
        where: { id },
        include: { payment: true },
      });
      const payment = order.payment;
      if (
        !payment ||
        payment.provider !== "Stripe" ||
        payment.transactionId !== intentId(refund.payment_intent) ||
        refund.currency !== "usd" ||
        cents(payment.amount) !== refund.amount ||
        !payment.amount.equals(order.totalPrice)
      )
        throw new Error("Refund does not match payment");
      if (order.status === "Cancelled" && payment.status === "Refunded") {
        // The bank can return a previously successful refund. Keep its ID
        // and the cancellation so retries cannot ship or initiate a new payout.
        if (refund.status === "failed" && order.refundId === refund.id) {
          await tx.order.update({
            where: { id },
            data: { payment: { update: { status: "RefundFailed" } } },
          });
          return "Failed";
        }
        return "Refunded";
      }
      // Ask Stripe to redeliver if the payment workflow is still settling.
      if (order.status === "Pending") throw new Error("Payment not settled");
      if (order.status !== "Confirmed" || payment.status !== "Completed")
        return "Failed";
      if (refund.status === "failed" || refund.status === "canceled") {
        if (
          order.refundId === refund.id ||
          (order.refundRequestId &&
            order.refundRequestId ===
              (attempt ?? refund.metadata?.refundRequestId))
        )
          await tx.order.update({
            where: { id },
            data: { refundRequestId: null, refundId: null },
          });
        return "Failed";
      }
      if (refund.status !== "succeeded") {
        await tx.order.update({ where: { id }, data: { refundId: refund.id } });
        return "Pending";
      }
      await tx.order.update({
        where: { id },
        data: {
          status: "Cancelled",
          refundId: refund.id,
          refundRequestId: null,
          payment: { update: { status: "Refunded" } },
        },
      });
      return "Refunded";
    });
  }
}
