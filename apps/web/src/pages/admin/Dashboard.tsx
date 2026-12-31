import { Link } from "react-router";
import type {
  AdminOrderListResponseDto,
  AdminStatsDto,
} from "@/types/admin-orders";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
export const money = (amount: number) => usd.format(amount);
const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  dateStyle: "medium",
});

export function Metrics({
  values,
}: {
  values: Record<string, string | number>;
}) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      {Object.entries(values).map(([label, value]) => (
        <div
          key={label}
          className="rounded-box border border-base-300 bg-base-200/40 p-4 md:p-5"
        >
          <dt className="text-base-content/75 text-sm">{label}</dt>
          <dd className="mt-2 break-all font-semibold text-xl tabular-nums tracking-tight sm:text-2xl">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function OrderList({
  orders,
  params,
}: {
  orders: AdminOrderListResponseDto["orders"];
  params?: URLSearchParams;
}) {
  if (!orders.length)
    return <p className="py-10 text-center">No orders found.</p>;
  return (
    <ul className="divide-y divide-base-300 rounded-box border border-base-300">
      {orders.map((order) => {
        const query = new URLSearchParams(params);
        query.set("order", String(order.id));
        return (
          <li key={order.id}>
            <Link
              to={`/admin/orders?${query}`}
              className="grid grid-cols-[1fr_auto] items-center gap-3 p-4 hover:bg-base-200 md:grid-cols-[2fr_1fr_1fr_1fr]"
            >
              <span className="min-w-0 break-words">
                <strong className="block font-medium">
                  {order.customerName === "N/A"
                    ? order.customerEmail
                    : order.customerName}
                </strong>
                <span className="break-all text-base-content/75 text-xs">
                  #{order.referenceId}
                </span>
              </span>
              <span className="badge badge-outline">{order.status}</span>
              <time className="text-sm" dateTime={order.date}>
                {date.format(new Date(order.date))}
              </time>
              <span className="text-right font-semibold tabular-nums">
                {money(order.amount)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function AdminDashboardPage({
  stats,
  recent,
}: {
  stats: AdminStatsDto;
  recent: AdminOrderListResponseDto;
}) {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-bold text-3xl tracking-tight">Dashboard</h1>
        <div className="flex flex-wrap gap-2">
          <Link to="/admin/products" className="btn min-h-11">
            Manage products
          </Link>
          <Link to="/admin/orders" className="btn btn-primary min-h-11">
            Manage orders
          </Link>
        </div>
      </div>
      <Metrics
        values={{
          Revenue: money(stats.totalRevenue),
          "Average order": money(stats.averageOrderValue),
          Customers: stats.totalCustomers,
          Delivered: stats.completedOrders,
        }}
      />
      <section className="space-y-3">
        <h2 className="font-semibold text-xl">Recent orders</h2>
        <OrderList orders={recent.orders} />
      </section>
    </div>
  );
}
