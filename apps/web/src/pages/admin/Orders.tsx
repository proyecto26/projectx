import { Form, Link, useNavigation, useSearchParams } from "react-router";
import { useAuthenticityToken } from "remix-utils/csrf/react";
import type { AdminOrderDetailDto } from "@/types/admin-orders";
import type { Route } from "../../routes/admin/+types/orders";
import { ShipTo } from "../checkout/ShipTo";
import { Metrics, money, OrderList } from "./Dashboard";

type Props = Route.ComponentProps["loaderData"] & {
  result: Route.ComponentProps["actionData"];
};
const statuses = [
  "Pending",
  "Confirmed",
  "Shipped",
  "Delivered",
  "Cancelled",
  "Failed",
];

function printLabel(order: AdminOrderDetailDto) {
  const popup = window.open("", "_blank");
  if (!popup) return;
  const { document } = popup;
  document.title = `Shipping label - ${order.referenceId}`;
  const heading = document.createElement("h1");
  heading.textContent = "Shipping label";
  document.body.append(heading);
  for (const value of [
    order.referenceId,
    [order.customer.firstName, order.customer.lastName]
      .filter(Boolean)
      .join(" "),
    order.customer.email,
    order.shippingAddress,
    order.createdAt.slice(0, 10),
    money(order.totalPrice),
  ]) {
    if (!value) continue;
    const line = document.createElement("p");
    line.textContent = value;
    document.body.append(line);
  }
  popup.print();
}

function OrderDetail({
  detail,
  result,
}: {
  detail: AdminOrderDetailDto;
  result: Props["result"];
}) {
  const csrf = useAuthenticityToken();
  const busy = useNavigation().state !== "idle";
  const next =
    detail.status === "Confirmed"
      ? "Shipped"
      : detail.status === "Shipped"
        ? "Delivered"
        : null;
  const cancel =
    detail.status === "Pending" && detail.payment?.status === "Pending";
  const refundable =
    detail.status === "Confirmed" &&
    detail.payment?.status === "Completed" &&
    detail.payment.provider === "Stripe" &&
    !!detail.payment.transactionId &&
    detail.payment.amount === detail.totalPrice;
  const [params] = useSearchParams();
  const back = new URLSearchParams(params);
  back.delete("order");
  return (
    <section className="space-y-4 rounded-box border border-base-300 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="break-all font-semibold text-lg">
          Order #{detail.referenceId}
        </h2>
        <Link className="btn btn-ghost min-h-11" to={`?${back}`}>
          Close details
        </Link>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-2 break-words">
          <p>
            {detail.customer.firstName} {detail.customer.lastName}
          </p>
          <p>{detail.customer.email}</p>
          <ShipTo address={detail.shippingAddress} />
          {!detail.refundPending &&
            detail.status !== "Cancelled" &&
            detail.payment?.status !== "Refunded" && (
              <button
                type="button"
                className="btn btn-outline min-h-11"
                onClick={() => printLabel(detail)}
              >
                Print label
              </button>
            )}
          {detail.payment?.status === "RefundFailed" ? (
            <div className="rounded-box border border-error p-3">
              <p className="font-semibold">Refund failed</p>
              <p>
                Verify the refund in Stripe and contact the customer to arrange
                repayment. Keep this order cancelled.
              </p>
              <Form method="post" preventScrollReset>
                <input type="hidden" name="csrf" value={csrf} />
                <input type="hidden" name="order" value={detail.id} />
                <details>
                  <summary className="min-h-11 cursor-pointer py-3 font-medium">
                    Record repayment
                  </summary>
                  <p className="mb-3 text-sm">
                    Confirm that you already repaid{" "}
                    <strong>{money(detail.totalPrice)}</strong> to the customer.
                    Their receipt will say so. This sends no money and can’t be
                    undone.
                  </p>
                  <button
                    type="submit"
                    className="btn btn-primary min-h-11 w-full sm:w-auto"
                    disabled={busy}
                    name="intent"
                    value="repaid"
                  >
                    {busy ? "Saving…" : "Confirm repayment"}
                  </button>
                </details>
              </Form>
            </div>
          ) : detail.payment?.status === "Repaid" ? (
            <div className="rounded-box border border-base-300 p-3">
              <p className="font-semibold">Customer repaid</p>
              <p>
                The refund failed and the store repaid{" "}
                {money(detail.totalPrice)}. Recorded
                {detail.payment.repaidAt &&
                  ` on ${detail.payment.repaidAt.slice(0, 10)}`}
                {detail.payment.repaidBy && ` by ${detail.payment.repaidBy}`}.
              </p>
            </div>
          ) : (
            <p>Payment · {detail.payment?.status ?? "Unavailable"}</p>
          )}
          <p>
            Order · <strong>{detail.status}</strong>
          </p>
        </div>
        <div className="space-y-2 tabular-nums">
          {detail.items.map((item) => (
            <div key={item.id} className="flex justify-between gap-2">
              <span>
                {item.quantity} × {item.productName}
              </span>
              <span>{money(item.total)}</span>
            </div>
          ))}
          <dl className="space-y-1 border-base-300 border-t pt-3">
            {Object.entries({
              Subtotal: detail.subtotal,
              Shipping: detail.shippingCost,
              Tax: detail.taxAmount,
              Total: detail.totalPrice,
            }).map(([label, total]) => (
              <div key={label} className="flex justify-between last:font-bold">
                <dt>{label}</dt>
                <dd>{money(total)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      {result &&
        ("error" in result ? (
          <p role="alert" className="text-error">
            {result.error}
          </p>
        ) : (
          detail.id === result.order &&
          detail.payment?.status !== "RefundFailed" && (
            <output>
              {result.message}{" "}
              {cancel && (
                <Link className="link" reloadDocument to={`?${params}`}>
                  Refresh
                </Link>
              )}
            </output>
          )
        ))}
      {refundable && (
        <Form method="post" preventScrollReset>
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="order" value={detail.id} />
          {detail.refundPending ? (
            <div className="space-y-3 rounded-box bg-base-200 p-4">
              <p className="font-medium">Refund in progress</p>
              <p className="text-sm">
                Shipping is on hold until Stripe confirms the outcome.
              </p>
              <button
                type="submit"
                className="btn btn-outline min-h-11"
                disabled={busy}
                name="intent"
                value="checkRefund"
              >
                {busy ? "Checking…" : "Check refund status"}
              </button>
            </div>
          ) : (
            <details className="rounded-box border border-base-300">
              <summary className="min-h-11 cursor-pointer px-4 py-3 font-medium">
                Refund order
              </summary>
              <div className="space-y-3 border-base-300 border-t p-4">
                <p className="max-w-prose text-sm">
                  Return <strong>{money(detail.totalPrice)}</strong> to the
                  original payment method, including shipping and tax. This
                  cancels the order and can’t be undone.
                </p>
                <button
                  type="submit"
                  className="btn btn-error min-h-11 w-full sm:w-auto"
                  disabled={busy}
                  name="intent"
                  value="refund"
                >
                  {busy ? "Refunding…" : "Confirm full refund"}
                </button>
              </div>
            </details>
          )}
        </Form>
      )}
      {(cancel ||
        (next &&
          detail.payment?.status === "Completed" &&
          !detail.refundPending)) && (
        <Form method="post" preventScrollReset>
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="order" value={detail.id} />
          {cancel ? (
            <details>
              <summary className="cursor-pointer py-3 font-medium">
                Request cancellation
              </summary>
              <p className="mb-3">
                This will ask the payment workflow to cancel the pending
                payment.
              </p>
              <button
                type="submit"
                className="btn btn-error min-h-11"
                disabled={busy}
                name="intent"
                value="cancel"
              >
                Confirm cancellation
              </button>
            </details>
          ) : (
            <button
              type="submit"
              className="btn btn-primary min-h-11"
              name="intent"
              value={next ?? ""}
              disabled={busy}
            >
              Mark as {next?.toLowerCase()}
            </button>
          )}
        </Form>
      )}
    </section>
  );
}

export function AdminOrdersPage({
  counts,
  list,
  query,
  detail,
  result,
}: Props) {
  const [params] = useSearchParams();
  const busy = useNavigation().state !== "idle";
  function page(n: number) {
    const target = new URLSearchParams(params);
    target.set("page", String(n));
    target.delete("order");
    return `?${target}`;
  }
  return (
    <div aria-busy={busy} className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-bold text-3xl tracking-tight">Orders</h1>
        <Link className="btn btn-outline min-h-11" to="/admin">
          Dashboard
        </Link>
      </div>
      {detail && (
        <OrderDetail key={detail.id} detail={detail} result={result} />
      )}
      <Metrics
        values={{
          Total: counts.total,
          Pending: counts.pending,
          "In progress": counts.inProduction,
          Delivered: counts.completed,
        }}
      />
      <Form
        key={JSON.stringify(query)}
        method="get"
        className="flex flex-wrap items-end gap-3"
      >
        <label className="w-full space-y-1 md:w-auto md:flex-1">
          <span className="block text-sm">Search orders</span>
          <input
            className="input min-h-11 w-full"
            type="search"
            name="search"
            maxLength={100}
            defaultValue={query.search}
            placeholder="Name, email or reference"
          />
        </label>
        <label className="w-full space-y-1 md:w-auto">
          <span className="block text-sm">Status</span>
          <select
            className="select min-h-11 w-full"
            name="status"
            defaultValue={query.status}
          >
            <option value="all">All statuses</option>
            {statuses.map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="btn btn-primary min-h-11"
          disabled={busy}
        >
          Apply
        </button>
        <Link
          className="btn btn-ghost min-h-11"
          to="/admin/orders"
          reloadDocument
        >
          Reset
        </Link>
      </Form>
      <OrderList orders={list.orders} params={params} />
      <nav
        aria-label="Order pages"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <span className="text-sm">
          {list.total} results · Page {list.page}
        </span>
        <div className="flex gap-2">
          {list.page > 1 && (
            <Link className="btn min-h-11" to={page(list.page - 1)}>
              Previous
            </Link>
          )}
          {list.page * list.limit < list.total && (
            <Link className="btn min-h-11" to={page(list.page + 1)}>
              Next
            </Link>
          )}
        </div>
      </nav>
    </div>
  );
}
