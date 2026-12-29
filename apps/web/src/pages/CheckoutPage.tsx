import { Elements } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import { useEffect, useState } from "react";
import { Link, Navigate, useFetcher } from "react-router";
import {
  OrderFailureStatus,
  OrderSuccessStatus,
  type OrderWorkflow,
} from "@/providers/workflows";
import type { loader as getSummary } from "@/routes/order/summary";
import { CheckoutForm } from "./checkout/CheckoutForm";
import { Receipt, usd } from "./checkout/Receipt";

let stripePromise: ReturnType<typeof loadStripe> | undefined;
interface CheckoutPageProps {
  error?: Error;
  isLoading: boolean;
  currentCheckoutWorkflow?: OrderWorkflow;
  cancelOrder?: {
    send: () => unknown;
    isPending: boolean;
    error?: Error;
  };
}

export function CheckoutUnavailable() {
  return (
    <section role="alert" className="mx-auto max-w-lg space-y-4 px-4 py-12">
      <h1 className="font-bold text-2xl">Checkout unavailable</h1>
      <p>
        We couldn’t load your order. Check your order history before trying to
        pay again.
      </p>
      <Link
        className="inline-flex min-h-11 items-center underline"
        to="/orders"
      >
        Order history
      </Link>
    </section>
  );
}

export const CheckoutPage = ({
  error,
  isLoading,
  currentCheckoutWorkflow: workflow,
  cancelOrder,
}: CheckoutPageProps) => {
  const orderId = workflow?.state?.orderId ?? workflow?.result?.orderId;
  const status = workflow?.state?.status;
  const finished =
    status &&
    (OrderSuccessStatus.includes(status) ||
      OrderFailureStatus.includes(status));
  const clientSecret =
    workflow?.result?.clientSecret ?? workflow?.state?.clientSecret;
  const { data, load } = useFetcher<typeof getSummary>();
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => {
    if (orderId && !finished)
      void load(`/order/${orderId}/summary?from=checkout`);
  }, [orderId, finished, load]);
  const order = data?.order.id === orderId ? data?.order : undefined;
  if (orderId && (finished || (order && order.status !== "Pending")))
    return <Navigate replace to={`/order/${orderId}/summary`} />;
  if (error || (!isLoading && !clientSecret)) return <CheckoutUnavailable />;
  if (isLoading || !order || !clientSecret)
    return <output className="mx-auto p-8">Loading your order…</output>;
  stripePromise ??= loadStripe(window.ENV.STRIPE_PUBLISHABLE_KEY);
  const closing = (cancelling && !cancelOrder?.error) || cancelOrder?.isPending;
  return (
    <div className="mx-auto grid w-full max-w-5xl items-start gap-6 px-4 py-8 text-gray-950 md:grid-cols-2 md:py-16 dark:text-gray-50">
      <Receipt order={order} />
      <section className="min-w-0 space-y-5 rounded-2xl border border-gray-200 bg-white p-5 text-gray-950 sm:p-7">
        <h1 className="font-bold text-2xl">Secure checkout</h1>
        <Elements
          key={order.id}
          options={{
            clientSecret,
            appearance: {
              theme: "stripe",
              variables: { colorPrimary: "#0f766e", borderRadius: "10px" },
            },
          }}
          stripe={stripePromise}
        >
          <CheckoutForm
            currentCheckoutWorkflow={workflow}
            total={usd(order.totalPrice)}
            paying={paying}
            setPaying={setPaying}
            disabled={!!closing}
          />
        </Elements>
        {cancelOrder && (
          <div className="text-center">
            <button
              type="button"
              disabled={paying || closing}
              onClick={() => {
                setCancelling(true);
                void cancelOrder.send();
              }}
              className="min-h-11 px-4 underline underline-offset-4 disabled:opacity-50"
            >
              {closing ? "Cancelling…" : "Cancel order"}
            </button>
            {cancelOrder.error && (
              <p role="alert">
                Couldn’t cancel this order. Check your order history.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
