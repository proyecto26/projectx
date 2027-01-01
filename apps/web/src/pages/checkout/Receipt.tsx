import type { OrderSummaryDto } from "@projectx/models";
import { ShipTo } from "./ShipTo";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
export const usd = currency.format;

export type BuyerReceipt = Pick<
  OrderSummaryDto,
  | "id"
  | "status"
  | "referenceId"
  | "items"
  | "subtotal"
  | "shippingAddress"
  | "shippingCost"
  | "taxAmount"
  | "totalPrice"
> & { paymentStatus?: string };

export function Receipt({ order }: { order: BuyerReceipt }) {
  const returned =
    order.paymentStatus === "Refunded" || order.paymentStatus === "Repaid";
  return (
    <section
      aria-label="Order details"
      className="min-w-0 rounded-2xl border border-gray-200 bg-white p-5 text-gray-900 sm:p-7 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
    >
      <h2 className="font-semibold text-xl">Order #{order.id}</h2>
      <ul className="divide-y divide-gray-200 dark:divide-gray-700">
        {order.items?.map((item) => (
          <li key={item.productId} className="flex items-center gap-3 py-5">
            {item.product?.imageUrl && (
              <img
                alt=""
                src={item.product.imageUrl}
                className="size-14 shrink-0 rounded-lg bg-gray-100 object-cover"
              />
            )}
            <div className="min-w-0 flex-1 break-words">
              <p className="font-medium">{item.product?.name || "Product"}</p>
              <p className="text-gray-600 text-sm dark:text-gray-300">
                Qty {item.quantity}
              </p>
            </div>
            <span className="tabular-nums">
              {usd(
                (item.priceAtPurchase ?? item.product?.estimatedPrice ?? 0) *
                  item.quantity,
              )}
            </span>
          </li>
        ))}
      </ul>
      <dl className="space-y-3 border-gray-200 border-t pt-5 text-sm tabular-nums dark:border-gray-700">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd>{usd(order.subtotal)}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Shipping</dt>
          <dd>{usd(order.shippingCost ?? 0)}</dd>
        </div>
        {!!order.taxAmount && (
          <div className="flex justify-between">
            <dt>Tax</dt>
            <dd>{usd(order.taxAmount)}</dd>
          </div>
        )}
        <div className="flex justify-between pt-2 font-bold text-lg">
          <dt>
            {returned || order.paymentStatus === "RefundFailed"
              ? "Original total (USD)"
              : "Total (USD)"}
          </dt>
          <dd>{usd(order.totalPrice)}</dd>
        </div>
        {returned && (
          <div className="flex justify-between font-semibold text-teal-800 dark:text-teal-300">
            <dt>{order.paymentStatus}</dt>
            <dd>{usd(order.totalPrice)}</dd>
          </div>
        )}
      </dl>
      {order.shippingAddress && (
        <div className="mt-5 border-gray-200 border-t pt-5 dark:border-gray-700">
          <ShipTo address={order.shippingAddress} />
        </div>
      )}
    </section>
  );
}
