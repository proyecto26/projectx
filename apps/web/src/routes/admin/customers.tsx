import {
  ArrowLeftIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import { data, Form, isRouteErrorResponse, Link } from "react-router";
import { z } from "zod";
import { storeMeta } from "@/config/store";
import { money } from "@/pages/admin/Dashboard";
import { loadCustomers } from "@/services/admin-customers.server";
import type { Route } from "./+types/customers";

export const meta = storeMeta("Customers");
const page = z.coerce.number().int().positive().max(1000000).default(1);
const query = z.object({
  page,
  history: page,
  search: z.string().trim().max(100).default(""),
  customer: z.coerce.number().int().positive().max(2147483647).optional(),
});
const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};
export const headers = () => privateHeaders;

export async function loader({ request, url }: Route.LoaderArgs) {
  const parsed = query.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) throw new Response(null, { status: 400 });
  const result = await loadCustomers(request, parsed.data);
  return data({ filters: parsed.data, result }, { headers: privateHeaders });
}

const date = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});
function fullName(customer: {
  firstName: string | null;
  lastName: string | null;
  id: number;
}) {
  return (
    [customer.firstName, customer.lastName].filter(Boolean).join(" ").trim() ||
    `Customer #${customer.id}`
  );
}
const directory = "/admin/customers";
const button = "btn min-h-11 rounded-lg shadow-none";
const accent = "bg-teal-700 text-white hover:bg-teal-800";
const muted = "text-sm text-base-content/70";
const row =
  "grid items-center gap-x-3 gap-y-1 px-4 py-4 hover:bg-base-200 focus-visible:outline-offset-[-2px] sm:px-6";
const columns =
  "grid-cols-[auto_minmax(0,1fr)_auto] md:grid-cols-[auto_minmax(0,1fr)_5rem_8rem_auto]";

export default function Customers({
  loaderData: { result, filters },
}: Route.ComponentProps) {
  const { customer, search, page, history } = filters;
  const current = customer ? history : page;
  function href(toPage: number, customerId?: number, historyPage = 1) {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (toPage > 1) params.set("page", String(toPage));
    if (customerId) params.set("customer", String(customerId));
    if (historyPage > 1) params.set("history", String(historyPage));
    return params.size ? `${directory}?${params}` : directory;
  }
  const step = (target: number) =>
    customer ? href(page, customer, target) : href(target);
  const pages = Math.max(1, Math.ceil(result.total / result.limit));
  return (
    <section className="mx-auto w-full min-w-0 max-w-7xl space-y-5 p-4 text-base-content sm:p-8">
      {result.kind === "history" ? (
        <>
          <Link
            to={href(page)}
            className="inline-flex min-h-11 items-center gap-2 hover:underline"
          >
            <ArrowLeftIcon className="size-4" />
            All customers
          </Link>
          <h1 className="break-words font-semibold text-3xl tracking-tight">
            {fullName(result.customer)}
          </h1>
          <p className="break-all">{result.customer.email}</p>
          <p className={muted}>
            Joined {date.format(new Date(result.customer.createdAt))}
          </p>
        </>
      ) : (
        <div>
          <h1 className="font-semibold text-3xl tracking-tight">Customers</h1>
          <p className={`mt-2 ${muted}`}>
            Find people who have placed orders and review their history.
          </p>
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-base-300 bg-base-100">
        {result.kind === "directory" ? (
          <>
            <Form
              method="get"
              role="search"
              className="flex flex-wrap items-center gap-2 p-4 sm:px-6"
            >
              <label className="input h-11 min-w-0 flex-1 rounded-lg border-base-300">
                <MagnifyingGlassIcon className="size-5 shrink-0" />
                <input
                  aria-label="Search customers by name or email"
                  key={search}
                  type="search"
                  placeholder="Name or email"
                  name="search"
                  defaultValue={search}
                  maxLength={100}
                  className="min-w-0"
                />
              </label>
              <button type="submit" className={`${button} ${accent}`}>
                Search
              </button>
              {search && (
                <Link to={directory} className="link px-1 text-sm">
                  Clear
                </Link>
              )}
            </Form>
            <div
              className={`grid ${columns} items-center gap-x-3 bg-base-200/70 px-4 py-3 font-medium text-xs uppercase tracking-wide sm:px-6`}
            >
              <span className="col-span-2">Customer ({result.total})</span>
              <span className="hidden md:block">Orders</span>
              <span className="hidden md:block">Last order</span>
              <span className="w-5" />
            </div>
            <ul className="divide-y divide-base-300">
              {result.customers.map((c) => (
                <li key={c.id}>
                  <Link to={href(page, c.id)} className={`${row} ${columns}`}>
                    <span
                      aria-hidden="true"
                      className="grid size-10 place-items-center rounded-full bg-teal-700 font-medium text-sm text-white"
                    >
                      {(
                        [c.firstName?.[0], c.lastName?.[0]].join("") ||
                        c.email[0]
                      )?.toUpperCase()}
                    </span>
                    <span className="min-w-0">
                      <strong className="block break-words font-semibold">
                        {fullName(c)}
                      </strong>
                      <span className={`block break-all ${muted}`}>
                        {c.email}
                      </span>
                    </span>
                    <span className="col-start-2 text-sm tabular-nums md:col-start-auto">
                      <span className="md:hidden">Orders </span>
                      {c.orderCount}
                    </span>
                    <span className={`col-start-2 md:col-start-auto ${muted}`}>
                      <span className="md:hidden">Last order </span>
                      {c.lastOrderAt
                        ? date.format(new Date(c.lastOrderAt))
                        : "—"}
                    </span>
                    <ChevronRightIcon className="col-start-3 row-start-1 size-5 md:col-start-auto md:row-start-auto" />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2 className="bg-base-200/70 px-4 py-4 font-semibold sm:px-6">
              Order history ({result.total})
            </h2>
            <ul className="divide-y divide-base-300">
              {result.orders.map((order) => (
                <li key={order.id}>
                  <Link
                    to={`/admin/orders?order=${order.id}`}
                    className={`${row} grid-cols-[1fr_auto_auto] md:grid-cols-[1fr_1fr_1fr_auto_auto]`}
                  >
                    <strong className="font-semibold">Order #{order.id}</strong>
                    <span className={`col-start-1 md:col-start-auto ${muted}`}>
                      {date.format(new Date(order.createdAt))}
                    </span>
                    <span className="col-start-1 text-sm md:col-start-auto">
                      {order.status}
                    </span>
                    <span className="col-start-2 row-start-1 font-medium tabular-nums md:col-start-auto md:row-start-auto">
                      {money(order.totalPrice)}
                    </span>
                    <ChevronRightIcon className="col-start-3 row-start-1 size-5 md:col-start-auto md:row-start-auto" />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
        {current > pages || !result.total ? (
          <p aria-live="polite" className="p-6">
            {current > pages ? (
              <Link className="link" to={step(1)}>
                Return to the first page
              </Link>
            ) : search ? (
              "No customers match this search."
            ) : (
              "No customers have placed orders yet."
            )}
          </p>
        ) : (
          pages > 1 && (
            <nav
              aria-label="Pagination"
              className="flex flex-wrap items-center justify-between gap-2 border-base-300 border-t p-4"
            >
              <span className={muted}>
                Page {current} of {pages}
              </span>
              <div className="flex gap-2">
                {current > 1 && (
                  <Link className={button} to={step(current - 1)}>
                    Previous
                  </Link>
                )}
                {current < pages && (
                  <Link className={button} to={step(current + 1)}>
                    Next
                  </Link>
                )}
              </div>
            </nav>
          )
        )}
      </div>
    </section>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const status = isRouteErrorResponse(error) ? error.status : 500;
  return (
    <div role="alert" className="space-y-4 p-6">
      <h1 className="font-semibold text-xl">
        {status === 403
          ? "Administrator access required"
          : status === 404
            ? "Customer not found"
            : status === 400
              ? "Invalid customer filters"
              : "Unable to load customers"}
      </h1>
      <Link className="link" to={status === 403 ? "/" : directory}>
        {status === 403 ? "Return home" : "All customers"}
      </Link>
    </div>
  );
}
