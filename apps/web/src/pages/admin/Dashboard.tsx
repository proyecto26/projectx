import { Banknote, PackageCheck, ReceiptText, Users } from "lucide-react";
import { useState } from "react";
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

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const panel =
  "rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900";
const muted = "text-sm text-slate-600 dark:text-slate-300";
const teal = "text-teal-700 dark:text-teal-300";

function SalesTrend({ sales }: { sales: AdminStatsDto["dailySales"] }) {
  const [days, setDays] = useState(7);
  const range = sales.slice(-days);
  const revenue = range.reduce((sum, item) => sum + item.revenue, 0);
  const count = range.reduce((sum, item) => sum + item.paidOrders, 0);
  const peak = Math.max(...range.map((item) => item.revenue), 0);
  return (
    <section className={`${panel} min-w-0 p-4 md:p-5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-lg">Revenue trend</h2>
        <div className="flex gap-1">
          {[7, 30].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={days === n}
              onClick={() => setDays(n)}
              className="min-h-11 rounded-lg px-3 font-medium text-sm hover:bg-teal-500/10 aria-pressed:bg-teal-700 aria-pressed:text-white"
            >
              {n} days
            </button>
          ))}
        </div>
      </div>
      <p
        className="my-3 flex flex-wrap items-baseline gap-2"
        aria-live="polite"
      >
        <strong className="break-all text-2xl tabular-nums">
          {money(revenue)}
        </strong>
        <span className={muted}>
          {count} paid {count === 1 ? "order" : "orders"}
        </span>
      </p>
      {peak > 0 ? (
        <>
          <svg
            viewBox={`0 0 ${days * 10} 100`}
            preserveAspectRatio="none"
            aria-hidden="true"
            className={`h-36 w-full ${teal}`}
          >
            {[0, 25, 50, 75, 100].map((y) => (
              <line
                key={y}
                x1={0}
                y1={y}
                x2={days * 10}
                y2={y}
                stroke="currentColor"
                opacity=".17"
              />
            ))}
            {range.map(({ day, revenue }, i) => {
              const height = (revenue / peak) * 100;
              return (
                <rect
                  key={day}
                  x={i * 10 + 1}
                  y={100 - height}
                  width={8}
                  height={height}
                  rx=".6"
                  fill="currentColor"
                >
                  <title>{`${day} · ${money(revenue)}`}</title>
                </rect>
              );
            })}
          </svg>
          <div className={`flex justify-between ${muted}`}>
            {range
              .filter((_, i) => [0, Math.floor(days / 2), days - 1].includes(i))
              .map(({ day }) => (
                <span key={day}>{shortDate.format(new Date(day))}</span>
              ))}
          </div>
        </>
      ) : (
        <p className="grid h-36 place-items-center text-center">
          No revenue for this period.
        </p>
      )}
      <details className="mt-3">
        <summary className={`cursor-pointer py-3 font-medium text-sm ${teal}`}>
          Daily sales by order date (UTC)
        </summary>
        <table className="w-full text-right text-sm tabular-nums">
          <thead>
            <tr>
              <th className="text-left">Date</th>
              <th>Paid orders</th>
              <th>Revenue</th>
            </tr>
          </thead>
          <tbody>
            {range.map((row) => (
              <tr className="border-base-300 border-t" key={row.day}>
                <th className="py-2 text-left font-normal">
                  {date.format(new Date(row.day))}
                </th>
                <td>{row.paidOrders}</td>
                <td>{money(row.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

export function AdminDashboardPage({
  stats,
  recent,
}: {
  stats: AdminStatsDto;
  recent: AdminOrderListResponseDto;
}) {
  const total = Object.values(stats.orderCounts).reduce((sum, n) => sum + n, 0);
  const metrics = [
    ["Paid revenue", money(stats.totalRevenue), Banknote],
    ["Avg. paid order", money(stats.averageOrderValue), ReceiptText],
    ["Customers", stats.totalCustomers, Users],
    ["Delivered", stats.completedOrders, PackageCheck],
  ] as const;
  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 text-slate-950 md:px-6 dark:text-slate-50">
      <header>
        <h1 className="font-bold text-3xl tracking-tight">Dashboard</h1>
        <p className={`mt-1 ${muted}`}>
          All-time totals · Paid orders exclude successful refunds.
        </p>
      </header>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {metrics.map(([label, value, Icon]) => (
          <div key={label} className={`${panel} p-3 sm:p-4`}>
            <dt className={`flex items-center gap-2 ${muted}`}>
              <Icon
                aria-hidden="true"
                size={18}
                className={`shrink-0 ${teal}`}
              />
              {label}
            </dt>
            <dd className="mt-2 break-all font-semibold text-xl tabular-nums tracking-tight sm:text-2xl">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-4 md:grid-cols-[minmax(0,1.65fr)_minmax(240px,1fr)] md:items-start">
        <SalesTrend sales={stats.dailySales} />
        <section className={`${panel} p-4 md:p-5`}>
          <h2 className="mb-3 flex items-center justify-between font-semibold text-lg">
            Order status <span className={muted}>{total} total</span>
          </h2>
          {Object.entries(stats.orderCounts).map(([status, n]) => (
            <Link
              key={status}
              to={`/admin/orders?status=${status}`}
              className="grid min-h-11 grid-cols-[6rem_1fr_auto] items-center gap-3 rounded text-sm hover:underline"
            >
              <span>{status}</span>
              <svg
                className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-700"
                aria-hidden="true"
              >
                <rect
                  width={`${total ? (n / total) * 100 : 0}%`}
                  height="100%"
                  fill="currentColor"
                  className={teal}
                />
              </svg>
              <span className="min-w-6 text-right font-semibold tabular-nums">
                {n}
              </span>
            </Link>
          ))}
        </section>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold text-xl">Recent orders</h2>
        <OrderList orders={recent.orders} />
      </section>
    </div>
  );
}
