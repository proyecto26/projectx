import { Link } from "react-router";
import { orderAPIUrl } from "@/config/app.config.server";
import { storeMeta } from "@/config/store";
import { type BuyerHistory, OrderHistory } from "@/pages/OrderHistory";
import { authRequest } from "@/services/http.server";
import type { Route } from "./+types/history";

export const meta = storeMeta("Order history");
export async function loader({ request }: Route.LoaderArgs) {
  const before = new URL(request.url).searchParams.get("before");
  if (
    before !== null &&
    (!/^[1-9]\d{0,9}$/.test(before) || Number(before) > 2147483647)
  )
    throw new Response("Invalid page", { status: 400 });
  const history = await authRequest<BuyerHistory>(
    request,
    `${orderAPIUrl}/order/history${before ? `?before=${before}` : ""}`,
  );
  if (!history) throw new Response("History unavailable", { status: 502 });
  return history;
}
export function ErrorBoundary() {
  return (
    <section className="mx-auto max-w-lg px-4 py-12">
      <h1 className="font-bold text-2xl">Order history unavailable</h1>
      <Link
        reloadDocument
        className="inline-flex min-h-11 items-center underline"
        to="/orders"
      >
        Try again
      </Link>
    </section>
  );
}
export default function History({ loaderData }: Route.ComponentProps) {
  return <OrderHistory {...loaderData} />;
}
