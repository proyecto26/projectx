import { type OrderEmailData, renderOrderEmail, usd } from "./receipt";

export type OrderRefundEmailData = OrderEmailData & { amount: number };

export function getOrderRefundedEmailHtml(data: OrderRefundEmailData) {
  return renderOrderEmail(
    data,
    "Order refunded",
    `We cancelled your order and refunded ${usd.format(data.amount)} to your original payment method. Your bank may take 5 to 10 business days to show the refund, or it may remove the original charge instead.`,
  );
}
