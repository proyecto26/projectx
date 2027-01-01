import { AlertCircle, Check, Clock, X } from "lucide-react";
import { useEffect } from "react";
import { Link, useRevalidator, useSearchParams } from "react-router";
import { OrderStatus, OrderSuccessStatus } from "@/providers/workflows";
import { type BuyerReceipt, Receipt } from "./checkout/Receipt";

function outcome(status: string, declined: boolean) {
  if (OrderSuccessStatus.includes(status))
    return {
      Icon: Check,
      title: "Order confirmed",
      description:
        "Payment received. You can find this receipt in your order history.",
    };
  if (status === OrderStatus.Cancelled)
    return {
      Icon: X,
      title: "Order cancelled",
      description:
        "This order is closed. You can start a new order from the marketplace.",
    };
  if (status === OrderStatus.Failed)
    return {
      Icon: AlertCircle,
      title: "Payment failed",
      description:
        "We couldn’t complete this payment. Start a new order to try again.",
    };
  if (status === OrderStatus.Pending && declined)
    return {
      Icon: AlertCircle,
      title: "Payment not completed",
      description:
        "Your order is still open. Return to checkout to try another card.",
    };
  return {
    Icon: Clock,
    title: "Confirming payment",
    description:
      "We’re checking the status of your order. Please wait before trying another payment.",
  };
}

export default function OrderSummary({ order }: { order: BuyerReceipt }) {
  const [params] = useSearchParams();
  const pending = order.status === OrderStatus.Pending;
  const declined = params.get("redirect_status") === "failed";
  const { Icon, title, description } = outcome(order.status, declined);
  const { state, revalidate } = useRevalidator();
  useEffect(() => {
    if (!pending || state !== "idle") return;
    const timer = setTimeout(() => void revalidate(), 4000);
    return () => clearTimeout(timer);
  }, [pending, state, revalidate]);
  return (
    <div className="mx-auto grid w-full max-w-5xl items-start gap-7 px-4 py-8 text-gray-950 md:grid-cols-2 md:gap-12 md:py-16 dark:text-gray-50">
      <section className="space-y-5">
        <div aria-live="polite">
          <Icon
            aria-hidden
            className={`mb-5 size-12 rounded-full p-3 ${Icon === AlertCircle ? "bg-red-100 text-red-800" : Icon === Check ? "bg-teal-100 text-teal-900" : "bg-gray-100 text-gray-700"}`}
          />
          <h1 className="font-bold text-3xl tracking-tight">{title}</h1>
          <p className="mt-3 max-w-sm text-gray-600 dark:text-gray-300">
            {order.paymentStatus === "RefundFailed"
              ? "Your refund failed. Contact the store with your order number to arrange another way to receive your money."
              : order.paymentStatus === "Refunded"
                ? "Your payment was refunded in full to the original payment method. Your bank may take a few days to show the credit."
                : order.paymentStatus === "Repaid"
                  ? "The store repaid you after your refund failed. If you haven’t received the money, contact the store with your order number."
                  : description}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-teal-700 px-5 font-semibold text-white hover:bg-teal-800"
            to={pending ? `/checkout/${order.referenceId}` : "/marketplace"}
          >
            {pending ? "Return to checkout" : "Continue shopping"}
          </Link>
          <Link
            className="inline-flex min-h-11 items-center underline underline-offset-4"
            to="/orders"
          >
            Order history
          </Link>
        </div>
      </section>
      <Receipt order={order} />
    </div>
  );
}
