import type { ConfigService } from "@nestjs/config";
import type { PrismaService } from "@projectx/db";
import {
  EmailAuthorizationError,
  type EmailService,
  EmailTemplates,
} from "@projectx/email";

import { OrderEmailService } from "./order-email.service";

function delivery(
  status = "Confirmed",
  payment = "Completed",
  origin = "https://shop.example",
) {
  const findUniqueOrThrow = jest.fn().mockResolvedValue({
    id: 27,
    status,
    refundId: "re_1",
    payment: payment ? { status: payment, amount: "52.50" } : null,
    user: { email: "buyer@example.test" },
    items: [
      {
        product: { name: "Red & blue <pair>", estimatedPrice: 90 },
        priceAtPurchase: "22.00",
        quantity: 2,
      },
    ],
    shippingCost: "6.00",
    taxAmount: "2.50",
    totalPrice: "52.50",
  });
  const sendEmail = jest
    .fn<
      ReturnType<EmailService["sendEmail"]>,
      Parameters<EmailService["sendEmail"]>
    >()
    .mockResolvedValue({ id: "delivery-1" });
  const service = new OrderEmailService(
    { get: () => origin } as unknown as ConfigService,
    { order: { findUniqueOrThrow } } as unknown as PrismaService,
    { sendEmail } as unknown as EmailService,
  );
  return {
    send: () => service.send("order-reference"),
    refund: (id = "re_1") => service.sendRefund("order-reference", id),
    sendEmail,
    findUniqueOrThrow,
  };
}

describe("order delivery", () => {
  it("reuses the same provider key and receipt on retry", async () => {
    const { send, sendEmail, findUniqueOrThrow } = delivery();
    sendEmail.mockRejectedValueOnce(new Error("Provider unavailable"));
    await expect(send()).rejects.toThrow("Order email delivery unavailable");
    await send();
    expect(findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({ where: { referenceId: "order-reference" } }),
    );
    const [first, second] = sendEmail.mock.calls;
    expect(second).toEqual(first);
    const [mail, template, key] = second;
    expect(template).toBe(EmailTemplates.OrderSuccess);
    expect(key).toBe("order/order-reference");
    expect(mail.to).toBe("buyer@example.test");
    expect(mail.subject).toContain("#27");
    for (const value of [
      "2 × Red &amp; blue &lt;pair&gt;",
      "$44.00",
      "Shipping",
      "$6.00",
      "Tax",
      "$2.50",
      "$52.50",
      "https://shop.example/order/27/summary",
    ])
      expect(mail.html).toContain(value);
    expect(mail.html).not.toContain("$90.00");
  });

  it.each([
    ["Cancelled", "Failed", EmailTemplates.OrderCancelled, "Order cancelled"],
    ["Cancelled", "", EmailTemplates.OrderCancelled, "Order cancelled"],
    ["Failed", "Failed", EmailTemplates.OrderFailed, "Payment failed"],
    ["Failed", "", EmailTemplates.OrderFailed, "Payment failed"],
  ])("explains %s with payment state '%s'", async (status, payment, template, title) => {
    const { send, sendEmail } = delivery(status, payment);
    await send();
    const [mail, selected] = sendEmail.mock.calls[0];
    expect(selected).toBe(template);
    expect(mail.html).toContain(title);
    expect(mail.html).toContain("weren’t charged");
    expect(mail.html).not.toContain("Total paid");
  });

  it.each([
    ["Cancelled", "Refunded"],
    ["Cancelled", "Completed"],
    ["Failed", "Pending"],
    ["Pending", "Pending"],
  ])("skips %s with a %s payment", async (status, payment) => {
    const { send, sendEmail } = delivery(status, payment);
    await send();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("tells the buyer about a full refund", async () => {
    const { refund, sendEmail } = delivery("Cancelled", "Refunded");
    await refund();
    const [mail, template, key] = sendEmail.mock.calls[0];
    expect(template).toBe(EmailTemplates.OrderRefunded);
    expect(key).toBe("refund/re_1");
    expect(mail.to).toBe("buyer@example.test");
    expect(mail.subject).toBe("Order refunded · #27");
    for (const value of [
      "refunded $52.50",
      "5 to 10 business days",
      "https://shop.example/order/27/summary",
    ])
      expect(mail.html).toContain(value);
  });

  it("skips a refund that the bank returned or another one replaced", async () => {
    const failed = delivery("Cancelled", "RefundFailed");
    await failed.refund();
    expect(failed.sendEmail).not.toHaveBeenCalled();
    const replaced = delivery("Cancelled", "Refunded");
    await replaced.refund("re_old");
    expect(replaced.sendEmail).not.toHaveBeenCalled();
  });

  it("does not query customer data until delivery is enabled", async () => {
    const { send, refund, findUniqueOrThrow } = delivery(
      "Confirmed",
      "Completed",
      "",
    );
    await send();
    await refund();
    expect(findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("requires an origin for the link, without a path", async () => {
    const { send, sendEmail } = delivery(
      "Confirmed",
      "Completed",
      "https://shop.example/orders",
    );
    await expect(send()).rejects.toMatchObject({
      type: "InvalidOrderEmailOrigin",
      nonRetryable: true,
    });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("stops on a permanent rejection, including after fulfillment", async () => {
    const { send, sendEmail } = delivery("Shipped");
    sendEmail.mockRejectedValueOnce(new EmailAuthorizationError());
    await expect(send()).rejects.toMatchObject({
      type: "OrderEmailRejected",
      nonRetryable: true,
    });
    expect(sendEmail.mock.calls[0][1]).toBe(EmailTemplates.OrderSuccess);
  });
});
