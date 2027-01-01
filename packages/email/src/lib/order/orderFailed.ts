import { type OrderEmailData, renderOrderEmail } from "./receipt";

export function getOrderFailedEmailHtml(data: OrderEmailData) {
  return renderOrderEmail(
    data,
    "Payment failed",
    "We couldn’t complete your payment. You weren’t charged for this order.",
  );
}

export function getOrderCancelledEmailHtml(data: OrderEmailData) {
  return renderOrderEmail(
    data,
    "Order cancelled",
    "Your order was cancelled before payment. You weren’t charged for this order.",
  );
}
