import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { OrderWorkflowData } from "@projectx/core";
import { OrderRepositoryService, PrismaService } from "@projectx/db";
import { OrderStatus, OrderSummaryDto, PaymentStatus } from "@projectx/models";
import { StripeService } from "@projectx/payment";
import type {
  AdminOrderCountsDto,
  AdminOrderDetailDto,
  AdminOrderListQueryDto,
  AdminOrderListResponseDto,
  AdminStatsDto,
} from "./dto";

// Fit two idempotent attempts inside the workflow's five-second setup budget.
const setupRequest = { timeout: 2_000, maxNetworkRetries: 0 };

/** A refund ends the payment, whether the money arrived or not. */
const wasRefunded = (payment?: { status: string } | null) =>
  payment?.status === PaymentStatus.Refunded ||
  payment?.status === PaymentStatus.RefundFailed ||
  payment?.status === PaymentStatus.Repaid;

@Injectable()
export class OrderService {
  readonly logger = new Logger(OrderService.name);
  constructor(
    @Inject(StripeService) public readonly stripeService: StripeService,
    @Inject(OrderRepositoryService)
    public readonly orderRepositoryService: OrderRepositoryService,
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async createOrder({ user, order }: OrderWorkflowData, deadline?: number) {
    // The repository returns the existing row on an activity retry.
    const newOrder = await this.orderRepositoryService.createOrder(
      user.id,
      {
        ...order,
        shippingCost: this.config.getOrThrow<number>("app.shippingCost"),
        taxAmount: 0,
      },
      deadline,
    );
    if (
      newOrder.userId !== user.id ||
      newOrder.status !== OrderStatus.Pending
    ) {
      throw new BadRequestException("Order is not available for checkout");
    }
    // The deadline can also expire during the commit. Never start a new
    // intent after that point or overwrite an admin cancellation.
    if (deadline !== undefined && Date.now() >= deadline) {
      await this.closeUnattachedOrder(
        user.id,
        order.referenceId,
        OrderStatus.Failed,
      );
      throw new Error("Payment setup expired");
    }
    if (newOrder.payment?.transactionId) {
      const intent = await this.stripeService.getPaymentIntent(
        newOrder.payment.transactionId,
        setupRequest,
      );
      if (!intent.client_secret) throw new Error("Payment setup incomplete");
      return { order: newOrder, clientSecret: intent.client_secret };
    }

    // Create payment intent with Stripe
    const amountInCents = Math.round(Number(newOrder.totalPrice) * 100);
    this.logger.log(
      `createOrder(${user.id}) - totalPrice: ${newOrder.totalPrice}, amountInCents: ${amountInCents}`,
    );
    const paymentIntent = await this.stripeService.createPaymentIntent(
      {
        amount: amountInCents, // Convert to cents
        metadata: {
          userId: user.id.toString(),
          referenceId: order.referenceId,
          orderId: String(newOrder.id),
          description: `Order ${order.referenceId}`,
        },
        currency: "usd",
      },
      order.referenceId,
      setupRequest,
    );
    if (!paymentIntent.client_secret)
      throw new Error("Payment setup incomplete");

    // A timed-out activity may still finish. Attach only while pending, under
    // the same row lock as cleanup, before ever releasing the client secret.
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "order" WHERE id = ${newOrder.id} AND status = 'Pending'
        FOR UPDATE`;
      if (!locked.length) throw new Error("Checkout closed");
      await tx.payment.create({
        data: {
          orderId: newOrder.id,
          amount: newOrder.totalPrice,
          provider: "Stripe",
          status: PaymentStatus.Pending,
          transactionId: paymentIntent.id,
        },
      });
    });

    return {
      order: newOrder,
      clientSecret: paymentIntent.client_secret,
    };
  }

  /**
   * Makes sure a cancelled order can't be paid anymore. The customer may have just
   * paid, so the answer says what happened with the payment.
   */
  async cancelPayment(
    referenceId: string,
  ): Promise<"cancelled" | "paid" | "processing"> {
    const order =
      await this.orderRepositoryService.getOrderByReferenceId(referenceId);
    const transactionId = order?.payment?.transactionId;
    if (!transactionId) return "cancelled";

    const outcomeOf = ({ status }: { status: string }) => {
      if (status === "succeeded") return "paid";
      if (status === "processing") return "processing";
      if (status === "canceled") return "cancelled";
      return undefined;
    };
    const current = await this.stripeService.getPaymentIntent(transactionId);
    const outcome = outcomeOf(current);
    if (outcome) return outcome;
    try {
      await this.stripeService.cancelPaymentIntent(transactionId);
      return "cancelled";
    } catch (error) {
      // It may have changed since reading it. Otherwise the activity retries
      const latest = await this.stripeService.getPaymentIntent(transactionId);
      const latestOutcome = outcomeOf(latest);
      if (latestOutcome) return latestOutcome;
      throw error;
    }
  }

  async closeUnattachedOrder(
    userId: number,
    referenceId: string,
    status: OrderStatus.Failed | OrderStatus.Cancelled,
  ) {
    return this.orderRepositoryService.closeUnattachedOrder(
      userId,
      referenceId,
      status,
    );
  }

  async resolveFailedSetup(userId: number, referenceId: string) {
    await this.closeUnattachedOrder(userId, referenceId, OrderStatus.Failed);
    const order =
      await this.orderRepositoryService.getOrderByReferenceId(referenceId);
    if (!order || order.userId !== userId) {
      return { status: OrderStatus.Failed };
    }
    const orderId = order.id;
    if (order.status !== OrderStatus.Pending) {
      return { orderId, status: order.status };
    }
    // Setup may have committed before the activity timed out. Reconcile that
    // intent instead of abandoning a usable payment or overwriting a charge.
    const outcome = await this.cancelPayment(referenceId);
    if (outcome === "processing") throw new Error("Payment still processing");
    if (outcome === "paid") {
      await this.reportPaymentConfirmed(orderId);
      return { orderId, status: OrderStatus.Confirmed };
    }
    await this.reportPaymentFailed(orderId);
    return { orderId, status: OrderStatus.Failed };
  }

  async reportPaymentFailed(
    orderId: number,
    status: OrderStatus.Failed | OrderStatus.Cancelled = OrderStatus.Failed,
  ) {
    return this.settle(orderId, status, PaymentStatus.Failed);
  }

  async reportPaymentConfirmed(orderId: number) {
    return this.settle(orderId, OrderStatus.Confirmed, PaymentStatus.Completed);
  }

  private async settle(
    orderId: number,
    status: OrderStatus,
    paymentStatus: PaymentStatus,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.Pending },
        data: { status },
      });
      if (!count) {
        // The commit may have succeeded but the activity acknowledgement was
        // lost. A retry must never undo subsequent fulfillment or a refund.
        const current = await tx.order.findUnique({
          where: { id: orderId },
          select: { status: true, payment: { select: { status: true } } },
        });
        if (
          status === OrderStatus.Confirmed &&
          current?.status === OrderStatus.Cancelled &&
          wasRefunded(current.payment)
        )
          return;
        const fulfilled =
          status === OrderStatus.Confirmed &&
          (current?.status === OrderStatus.Shipped ||
            current?.status === OrderStatus.Delivered);
        if (!current || (current.status !== status && !fulfilled)) {
          throw new Error("Conflicting order status");
        }
        if (
          current.payment?.status === paymentStatus ||
          wasRefunded(current.payment)
        )
          return;
      }
      // A missing payment or write error rolls back the order and retries both.
      await tx.payment.update({
        where: {
          orderId,
          status: { in: [PaymentStatus.Pending, paymentStatus] },
        },
        data: { status: paymentStatus },
      });
    });
  }

  async getBuyerHistory(userId: number, before?: number) {
    const rows = await this.prisma.order.findMany({
      where: { userId, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: "desc" },
      take: 21,
      select: {
        id: true,
        status: true,
        totalPrice: true,
        createdAt: true,
        payment: { select: { status: true } },
      },
    });
    return {
      orders: rows.slice(0, 20).map(({ payment, ...row }) => ({
        ...row,
        totalPrice: Number(row.totalPrice),
        paymentStatus: payment?.status,
      })),
      next: rows.length > 20 ? rows[19]?.id : undefined,
    };
  }

  async getOrderSummaryById(
    orderId: number,
    userId: number,
  ): Promise<OrderSummaryDto> {
    this.logger.log(`getOrderSummaryById(${orderId})`);
    const order = await this.orderRepositoryService.getOrderById(orderId);
    if (order?.userId !== userId) {
      throw new NotFoundException("Order not found");
    }

    // Calculate subtotal from line items
    const subtotal =
      order.items?.reduce(
        (acc, item) =>
          acc +
          Number(item.priceAtPurchase ?? item.product?.estimatedPrice ?? 0) *
            item.quantity,
        0,
      ) || 0;

    // Initial breakdown from DB records
    const shipping = Number(order.shippingCost || 0);
    let taxes = Number(order.taxAmount || 0);

    const payment = order.payment;
    if (payment?.transactionId && !wasRefunded(payment)) {
      try {
        const paymentIntent = await this.stripeService.getPaymentIntent(
          payment.transactionId,
        );

        // Try to get breakdown from Stripe directly (as a fallback if our calculation differs)
        const totalTaxAmount =
          paymentIntent.amount_details?.tax?.total_tax_amount;
        if (typeof totalTaxAmount === "number" && totalTaxAmount > 0) {
          taxes = totalTaxAmount / 100; // Convert cents to dollars
        }

        const paymentMethod = paymentIntent.payment_method;
        if (paymentMethod && typeof paymentMethod !== "string") {
          // Now we have a proper PaymentMethod object
          if (paymentMethod.card) {
            payment.cardBrand = paymentMethod.card.brand;
            payment.last4 = paymentMethod.card.last4;
            payment.expMonth = paymentMethod.card.exp_month;
            payment.expYear = paymentMethod.card.exp_year;
          }

          if (
            !payment.billingAddress &&
            paymentMethod.billing_details?.address
          ) {
            const addr = paymentMethod.billing_details.address;
            payment.billingAddress = `${paymentMethod.billing_details.name || ""}\n${addr.line1 || ""}${addr.line2 ? `, ${addr.line2}` : ""}\n${addr.city || ""}, ${addr.state || ""} ${addr.postal_code || ""}`;
          }
        }

        // Enrich shipping from Stripe if missing
        if (!order.shippingAddress && paymentIntent.shipping?.address) {
          const addr = paymentIntent.shipping.address;
          order.shippingAddress = `${paymentIntent.shipping.name || ""}\n${addr.line1 || ""}${addr.line2 ? `, ${addr.line2}` : ""}\n${addr.city || ""}, ${addr.state || ""} ${addr.postal_code || ""}`;
        }
      } catch (error) {
        this.logger.error(
          `Error enriching order ${orderId} with Stripe info`,
          error,
        );
      }
    }

    const orderSummary = new OrderSummaryDto({
      ...order,
      subtotal,
      shippingCost: shipping,
      taxAmount: taxes,
    });

    return orderSummary;
  }

  async getAdminStats(): Promise<AdminStatsDto> {
    this.logger.log("getAdminStats()");

    // Get aggregate statistics in parallel
    const [orderStats, customerCount, deliveredOrders, totalOrders] =
      await Promise.all([
        this.prisma.order.aggregate({
          _sum: { totalPrice: true },
          _avg: { totalPrice: true },
          where: { payment: { status: PaymentStatus.Completed } },
        }),
        this.prisma.order.findMany({
          select: { userId: true },
          distinct: ["userId"],
        }),
        this.prisma.order.findMany({
          where: {
            status: OrderStatus.Delivered,
          },
          select: {
            createdAt: true,
            updatedAt: true,
          },
        }),
        this.prisma.order.count(),
      ]);

    // Count orders by status
    const [pendingCount, completedCount] = await Promise.all([
      this.prisma.order.count({
        where: { status: OrderStatus.Pending },
      }),
      this.prisma.order.count({
        where: { status: OrderStatus.Delivered },
      }),
    ]);

    const totalRevenue = Number(orderStats._sum.totalPrice || 0);
    const averageOrderValue = Number(orderStats._avg.totalPrice || 0);
    const totalCustomers = customerCount.length;
    const conversionRate =
      totalOrders > 0 ? (completedCount / totalOrders) * 100 : 0;
    const pendingPercentage =
      totalOrders > 0 ? (pendingCount / totalOrders) * 100 : 0;

    // Calculate average delivery time
    let avgDeliveryTime: number | undefined;
    if (deliveredOrders.length > 0) {
      const totalDeliveryTime = deliveredOrders.reduce((acc, order) => {
        const deliveryTimeMs =
          order.updatedAt.getTime() - order.createdAt.getTime();
        return acc + deliveryTimeMs;
      }, 0);
      avgDeliveryTime =
        totalDeliveryTime / deliveredOrders.length / (1000 * 60 * 60); // Convert to hours
    }

    return {
      totalRevenue,
      averageOrderValue,
      pendingOrders: pendingCount,
      pendingPercentage,
      completedOrders: completedCount,
      totalCustomers,
      conversionRate,
      avgDeliveryTime,
    };
  }

  async getAdminOrderList(
    query: AdminOrderListQueryDto,
  ): Promise<AdminOrderListResponseDto> {
    this.logger.log("getAdminOrderList()");

    const page = query.page || 1;
    const limit = query.limit || 10;
    const skip = (page - 1) * limit;

    // Build where clause
    const where: Record<string, unknown> = {};

    // Filter by status
    if (query.status && query.status !== "all") {
      where.status = query.status as OrderStatus;
    }

    // Search filter
    if (query.search) {
      where.OR = [
        { referenceId: { contains: query.search, mode: "insensitive" } },
        { user: { email: { contains: query.search, mode: "insensitive" } } },
        {
          user: {
            firstName: { contains: query.search, mode: "insensitive" },
          },
        },
        { user: { lastName: { contains: query.search, mode: "insensitive" } } },
      ];
    }

    // Fetch orders with pagination
    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: {
          user: {
            select: {
              email: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: limit,
      }),
      this.prisma.order.count({ where }),
    ]);

    // Transform to DTO
    const orderList = orders.map((order) => ({
      id: order.id,
      referenceId: order.referenceId,
      customerName:
        `${order.user.firstName || ""} ${order.user.lastName || ""}`.trim() ||
        "N/A",
      customerEmail: order.user.email,
      type: "Standard", // Default type, can be enhanced later
      status: order.status,
      amount: Number(order.totalPrice),
      date: order.createdAt,
    }));

    return {
      orders: orderList,
      total,
      page,
      limit,
    };
  }

  async getAdminOrderCounts(): Promise<AdminOrderCountsDto> {
    this.logger.log("getAdminOrderCounts()");

    const [total, pending, confirmed, shipped, completed] = await Promise.all([
      this.prisma.order.count(),
      this.prisma.order.count({ where: { status: OrderStatus.Pending } }),
      this.prisma.order.count({ where: { status: OrderStatus.Confirmed } }),
      this.prisma.order.count({ where: { status: OrderStatus.Shipped } }),
      this.prisma.order.count({ where: { status: OrderStatus.Delivered } }),
    ]);

    // In production = Confirmed + Shipped
    const inProduction = confirmed + shipped;

    return {
      total,
      pending,
      inProduction,
      completed,
    };
  }

  async getAdminOrderDetail(id: number): Promise<AdminOrderDetailDto> {
    this.logger.log(`getAdminOrderDetail(${id})`);

    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: { select: { name: true } },
          },
        },
        user: {
          select: {
            email: true,
            firstName: true,
            lastName: true,
          },
        },
        payment: { include: { admin: { select: { email: true } } } },
      },
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    // Calculate subtotal from line items
    const subtotal =
      order.items?.reduce(
        (acc, item) => acc + Number(item.priceAtPurchase) * item.quantity,
        0,
      ) || 0;

    // Transform items to DTO format
    const items = order.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.product?.name || "Unknown Product",
      quantity: item.quantity,
      price: Number(item.priceAtPurchase),
      total: Number(item.priceAtPurchase) * item.quantity,
    }));

    // Transform customer info
    const customer = {
      email: order.user.email,
      firstName: order.user.firstName || undefined,
      lastName: order.user.lastName || undefined,
    };

    // Transform payment info if exists
    let payment:
      | {
          status: PaymentStatus;
          amount: number;
          provider: string;
          transactionId?: string;
          paymentMethod?: string;
          billingAddress?: string;
          repaidAt?: Date;
          repaidBy?: string;
        }
      | undefined;
    if (order.payment) {
      payment = {
        status: order.payment.status as PaymentStatus,
        amount: Number(order.payment.amount),
        provider: order.payment.provider,
        transactionId: order.payment.transactionId || undefined,
        paymentMethod: order.payment.paymentMethod || undefined,
        billingAddress: order.payment.billingAddress || undefined,
        repaidAt: order.payment.repaidAt || undefined,
        repaidBy: order.payment.admin?.email,
      };
    }

    return {
      id: order.id,
      referenceId: order.referenceId,
      refundPending:
        order.status === OrderStatus.Confirmed &&
        !!(order.refundRequestId || order.refundId),
      status: order.status as OrderStatus,
      totalPrice: Number(order.totalPrice),
      subtotal,
      shippingCost: Number(order.shippingCost || 0),
      taxAmount: Number(order.taxAmount || 0),
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      shippingAddress: order.shippingAddress || undefined,
      items,
      customer,
      payment,
    };
  }

  async updateOrderStatus(
    id: number,
    status: OrderStatus,
  ): Promise<AdminOrderDetailDto> {
    this.logger.log(`updateOrderStatus(${id}, ${status})`);

    const previous =
      status === OrderStatus.Shipped
        ? OrderStatus.Confirmed
        : status === OrderStatus.Delivered
          ? OrderStatus.Shipped
          : undefined;
    if (!previous) throw new BadRequestException("Invalid fulfillment status");
    // A stale form must never roll back fulfillment or override a payment decision.
    const { count } = await this.prisma.order.updateMany({
      where: {
        id,
        status: previous,
        refundRequestId: null,
        refundId: null,
        payment: { status: PaymentStatus.Completed },
      },
      data: { status },
    });
    if (!count) {
      if (
        !(await this.prisma.order.findUnique({
          where: { id },
          select: { id: true },
        }))
      )
        throw new NotFoundException("Order not found");
      throw new BadRequestException("Order is not eligible for this change");
    }
    return this.getAdminOrderDetail(id);
  }

  async getPendingOrder(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      select: {
        status: true,
        userId: true,
        referenceId: true,
        payment: { select: { status: true } },
      },
    });
    if (!order) throw new NotFoundException("Order not found");
    if (
      order.status !== OrderStatus.Pending ||
      (order.payment && order.payment.status !== PaymentStatus.Pending)
    )
      throw new BadRequestException("Only pending orders can be cancelled");
    return order;
  }
}
