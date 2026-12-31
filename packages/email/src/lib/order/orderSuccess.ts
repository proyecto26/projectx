import { type OrderReceipt, renderOrderEmail } from "./receipt";

export function getOrderSuccessEmailHtml(data: OrderReceipt) {
  return renderOrderEmail(
    data,
    "Order confirmed",
    "Thanks for your purchase. We received your payment.",
    data,
  );
}
