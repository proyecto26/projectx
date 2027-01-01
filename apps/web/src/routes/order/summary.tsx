import type { OrderSummaryDto } from "@projectx/models";
import { Link, redirect } from "react-router";
import { orderAPIUrl } from "@/config/app.config.server";
import { storeMeta } from "@/config/store";
import OrderSummary from "@/pages/OrderSummary";
import { authRequest } from "@/services/http.server";
import type { Route } from "./+types/summary";

export const meta = storeMeta("Order summary");

export async function loader({ request, params }: Route.LoaderArgs) {
  const { orderId } = params;
  if (!/^[1-9]\d{0,9}$/.test(orderId) || Number(orderId) > 2147483647)
    throw new Response("Invalid order", { status: 404 });
  const url = new URL(request.url);
  if (
    url.searchParams.has("payment_intent_client_secret") ||
    url.searchParams.has("payment_intent")
  ) {
    const suffix =
      url.searchParams.get("redirect_status") === "failed"
        ? "?redirect_status=failed"
        : "";
    throw redirect(`/order/${orderId}/summary${suffix}`);
  }
  const order = await authRequest<OrderSummaryDto>(
    request,
    `${orderAPIUrl}/order/summary/${orderId}`,
    {
      errorHandler(response) {
        throw new Response("Order unavailable", { status: response.status });
      },
    },
  );
  if (!order) throw new Response("Order unavailable", { status: 404 });
  // Keep billing and payment details on the server, except for the refund outcome.
  const {
    id,
    status,
    referenceId,
    items,
    subtotal,
    shippingAddress,
    shippingCost,
    taxAmount,
    totalPrice,
  } = order;
  return {
    order: {
      paymentStatus: order.payment?.status,
      id,
      status,
      referenceId,
      items,
      subtotal,
      shippingAddress,
      shippingCost,
      taxAmount,
      totalPrice,
    },
  };
}

export function ErrorBoundary() {
  return (
    <section className="mx-auto max-w-lg space-y-4 px-4 py-12">
      <h1 className="font-bold text-2xl">Order unavailable</h1>
      <p>Check your order history before retrying a payment.</p>
      <Link
        className="inline-flex min-h-11 items-center underline"
        to="/orders"
      >
        Order history
      </Link>
    </section>
  );
}
export default function Summary({ loaderData }: Route.ComponentProps) {
  return <OrderSummary order={loaderData.order} />;
}
