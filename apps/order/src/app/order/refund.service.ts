import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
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
const isActive = ({ status }: StripeRefund) =>
  status !== "failed" && status !== "canceled";

/** Adds up what Stripe returned, in one refund or in several parts. */
function summarize(refunds: StripeRefund[], intent: string, amount: number) {
  const active = refunds.filter(
    (refund) =>
      isActive(refund) &&
      refund.currency === "usd" &&
      intentId(refund.payment_intent) === intent,
  );
  const returned = active.reduce((total, refund) => total + refund.amount, 0);
  return {
    returned,
    covered: returned === amount,
    pending: active.some((refund) => refund.status !== "succeeded"),
  };
}

@Injectable()
export class RefundService {
  constructor(
    private readonly db: PrismaService,
    private readonly stripe: StripeService,
  ) {}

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
      };
    });
    if (!order) return { status: "Refunded" };

    const { intent, amount, refundRequestId, refundId } = order;
    let refunds: StripeRefund[];
    let created: StripeRefund | undefined;
    try {
      // Stripe may have returned the money already, from its dashboard or after
      // a lost response. Create a refund only when this payment has none.
      refunds = await this.stripe.listRefunds(intent);
      if (
        !refundId &&
        !refunds.some(
          (refund) =>
            isActive(refund) ||
            refund.metadata?.refundRequestId === refundRequestId,
        )
      ) {
        created = await this.stripe.refundPaymentIntent(
          intent,
          amount,
          refundRequestId,
        );
        refunds = [created, ...refunds];
      }
    } catch (error) {
      if (error instanceof RefundRejectedError) {
        await this.release(id, refundRequestId);
        throw new BadRequestException("Stripe rejected the refund");
      }
      throw new ServiceUnavailableException("Refund status unavailable");
    }
    if (
      created &&
      (intentId(created.payment_intent) !== intent ||
        created.amount !== amount ||
        created.currency !== "usd")
    )
      throw new ServiceUnavailableException(
        "Refund details do not match the payment",
      );
    const status = await this.apply(id, intent, refunds, created?.id);
    if (status === "Partial") {
      await this.release(id, refundRequestId);
      throw new ConflictException("Stripe returned part of the payment");
    }
    if (status === "Failed")
      throw new BadRequestException("Stripe rejected the refund");
    return { status };
  }

  private async release(id: number, refundRequestId: string) {
    await this.db.order.updateMany({
      where: { id, refundRequestId, refundId: null, status: "Confirmed" },
      data: { refundRequestId: null },
    });
  }

  /** Records that the store repaid the buyer after the refund failed. */
  async recordRepayment(id: number, adminId: number) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "order" WHERE id = ${id} FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id },
        include: { payment: true },
      });
      if (!order) throw new NotFoundException("Order not found");
      // A repeated submission keeps the first record.
      if (order.payment?.status === "Repaid") return { status: "Repaid" };
      if (order.payment?.status !== "RefundFailed")
        throw new BadRequestException("This order has no failed refund");
      await tx.payment.update({
        where: { orderId: id },
        data: { status: "Repaid", repaidBy: adminId, repaidAt: new Date() },
      });
      return { status: "Repaid" };
    });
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
    if (!payment) return;
    if (object.object === "charge" && cents(payment.amount) !== object.amount)
      return;
    // Events can be delivered out of order, and one refund can be a part of the
    // payment. Read every refund to know how much was returned.
    const refunds = await this.stripe.listRefunds(intent);
    await this.apply(payment.orderId, intent, refunds);
  }

  private async apply(
    id: number,
    intent: string,
    refunds: StripeRefund[],
    createdId?: string,
  ) {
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
        payment.transactionId !== intent ||
        !payment.amount.equals(order.totalPrice)
      )
        throw new Error("Refund does not match payment");
      const { returned, covered, pending } = summarize(
        refunds,
        intent,
        cents(payment.amount),
      );
      // The order keeps the newest refund that held or cancelled it. A list
      // without that refund is older and can't say that a part failed.
      const known = refunds.some((refund) => refund.id === order.refundId);
      if (order.status === "Cancelled" && payment.status === "Refunded") {
        // The bank can return a previously successful refund. Keep its ID
        // and the cancellation so retries cannot ship or initiate a new payout.
        if (!covered && known) {
          await tx.order.update({
            where: { id },
            data: { payment: { update: { status: "RefundFailed" } } },
          });
          return "Failed";
        }
        return "Refunded";
      }
      if (order.status === "Cancelled" && payment.status === "RefundFailed") {
        // The store can send the money again from Stripe. Only a newer refund
        // settles the payment, never a list read before the first one failed.
        const refundId = refunds.find(isActive)?.id;
        if (covered !== "full" || !known || refundId === order.refundId)
          return "Failed";
        await tx.order.update({
          where: { id },
          data: { refundId, payment: { update: { status: "Refunded" } } },
        });
        return "Refunded";
      }
      // Ask Stripe to redeliver if the payment workflow is still settling.
      if ((covered || pending) && order.status === "Pending")
        throw new Error("Payment not settled");
      if (order.status !== "Confirmed" || payment.status !== "Completed")
        return "Failed";
      const refundId = refunds.find(isActive)?.id;
      // Hold the shipment until Stripe settles every part, even if they don't
      // add up to the payment yet.
      if (pending) {
        await tx.order.update({ where: { id }, data: { refundId } });
        return "Pending";
      }
      if (!covered) {
        const failed = refunds.some(
          (refund) =>
            !isActive(refund) &&
            (refund.id === createdId ||
              (order.refundRequestId &&
                order.refundRequestId === refund.metadata?.refundRequestId)),
        );
        if (known || failed)
          await tx.order.update({
            where: { id },
            data: { refundRequestId: null, refundId: null },
          });
        else if (order.refundId) return "Pending";
        return returned ? "Partial" : "Failed";
      }
      await tx.order.update({
        where: { id },
        data: {
          status: "Cancelled",
          refundId,
          refundRequestId: null,
          payment: { update: { status: "Refunded" } },
        },
      });
      return "Refunded";
    });
  }
}
