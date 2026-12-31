import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "@projectx/db";
import {
  EmailAuthorizationError,
  EmailService,
  EmailTemplates,
  EmailValidationError,
  getEmailTemplate,
  storeSettings,
} from "@projectx/email";
import { OrderStatus, PaymentStatus } from "@projectx/models/enums";
import { ApplicationFailure } from "@temporalio/common";

function storefront(value: string) {
  if (URL.canParse(value)) {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol === "https:" || (local && url.protocol === "http:")) &&
      (!storeSettings.origin || storeSettings.origin === url.origin) &&
      (value === url.origin || value === `${url.origin}/`)
    )
      return url.origin;
  }
  throw ApplicationFailure.nonRetryable(
    "Set ORDER_EMAIL_ORIGIN to the storefront origin",
    "InvalidOrderEmailOrigin",
  );
}

// Fulfillment may have advanced between settlement and delivery. A refund
// must never turn a paid order into a notice claiming there was no charge.
function notice(status: string, payment?: string) {
  if (
    payment === PaymentStatus.Completed &&
    (status === OrderStatus.Confirmed ||
      status === OrderStatus.Shipped ||
      status === OrderStatus.Delivered)
  )
    return {
      template: EmailTemplates.OrderSuccess,
      title: "Order confirmed",
    } as const;
  if (payment && payment !== PaymentStatus.Failed) return;
  if (status === OrderStatus.Cancelled)
    return {
      template: EmailTemplates.OrderCancelled,
      title: "Order cancelled",
    } as const;
  if (status === OrderStatus.Failed)
    return {
      template: EmailTemplates.OrderFailed,
      title: "Payment failed",
    } as const;
}

@Injectable()
export class OrderEmailService {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EmailService) private readonly email: EmailService,
  ) {}

  async send(referenceId: string) {
    const configured = this.config.get<string>("ORDER_EMAIL_ORIGIN")?.trim();
    if (!configured) return;
    const origin = storefront(configured);
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { referenceId },
      select: {
        id: true,
        status: true,
        shippingCost: true,
        taxAmount: true,
        totalPrice: true,
        user: { select: { email: true } },
        payment: { select: { status: true } },
        items: {
          orderBy: { id: "asc" },
          select: {
            quantity: true,
            priceAtPurchase: true,
            product: { select: { name: true } },
          },
        },
      },
    });
    const message = notice(order.status, order.payment?.status);
    if (!message) return;
    const orderId = order.id;
    const html = getEmailTemplate(message.template, {
      orderId,
      orderUrl: `${origin}/order/${orderId}/summary`,
      items: order.items.map((item) => ({
        name: item.product.name,
        quantity: item.quantity,
        price: Number(item.priceAtPurchase),
      })),
      shipping: Number(order.shippingCost),
      tax: Number(order.taxAmount),
      total: Number(order.totalPrice),
    });
    if (!html)
      throw ApplicationFailure.nonRetryable("Order email template missing");
    try {
      await this.email.sendEmail(
        {
          to: order.user.email,
          subject: `${message.title} · #${orderId}`,
          html,
        },
        message.template,
        `order/${referenceId}`,
      );
    } catch (error) {
      if (
        error instanceof EmailAuthorizationError ||
        error instanceof EmailValidationError
      )
        throw ApplicationFailure.nonRetryable(
          "Order email rejected",
          "OrderEmailRejected",
        );
      throw new Error("Order email delivery unavailable");
    }
  }
}
