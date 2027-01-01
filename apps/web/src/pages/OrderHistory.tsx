import { Link } from "react-router";
import { usd } from "./checkout/Receipt";

export type BuyerHistory = {
  orders: {
    id: number;
    createdAt: string;
    status: string;
    paymentStatus?: string;
    totalPrice: number;
  }[];
  next?: number;
};

export function OrderHistory({ orders, next }: BuyerHistory) {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 text-gray-950 dark:text-gray-50">
      <h1 className="font-bold text-3xl">Order history</h1>
      {!orders.length && <p>No orders on this page.</p>}
      <ul className="space-y-3">
        {orders.map((order) => (
          <li key={order.id}>
            <Link
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 hover:border-teal-700 dark:border-gray-700"
              to={`/order/${order.id}/summary`}
            >
              <div>
                <p className="font-semibold">Order #{order.id}</p>
                <time
                  className="text-gray-600 text-sm dark:text-gray-300"
                  dateTime={order.createdAt}
                >
                  {order.createdAt.slice(0, 10)}
                </time>
              </div>
              <span>
                {order.status}
                {order.paymentStatus === "RefundFailed" && (
                  <span className="block text-red-800 text-sm dark:text-red-300">
                    Refund failed
                  </span>
                )}
                {(order.paymentStatus === "Refunded" ||
                  order.paymentStatus === "Repaid") && (
                  <span className="block text-sm text-teal-800 dark:text-teal-300">
                    {order.paymentStatus}
                  </span>
                )}
              </span>
              <span className="font-semibold tabular-nums">
                {usd(order.totalPrice)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <nav aria-label="Orders" className="flex flex-wrap gap-5">
        {next && (
          <Link
            className="inline-flex min-h-11 items-center underline"
            to={`/orders?before=${next}`}
          >
            Older orders
          </Link>
        )}
        <Link
          className="inline-flex min-h-11 items-center underline"
          to="/orders"
        >
          Latest orders
        </Link>
        <Link
          className="inline-flex min-h-11 items-center underline"
          to="/marketplace"
        >
          Continue shopping
        </Link>
      </nav>
    </div>
  );
}
