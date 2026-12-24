import {
  PaymentElement,
  useElements,
  useStripe,
} from "@stripe/react-stripe-js";
import { motion } from "framer-motion";
import { type SubmitEvent, useState } from "react";

import type { OrderWorkflow } from "@/providers/workflows";
import { paymentFailureMessage } from "./paymentFailureMessage";

interface CheckoutFormProps {
  currentCheckoutWorkflow?: OrderWorkflow;
  total: string;
  paying: boolean;
  setPaying: (value: boolean) => void;
  disabled: boolean;
}

export const CheckoutForm = ({
  currentCheckoutWorkflow,
  total,
  paying: isLoading,
  setPaying: setIsLoading,
  disabled,
}: CheckoutFormProps) => {
  const stripe = useStripe();
  const elements = useElements();

  const [message, setMessage] = useState<string | null>(null);
  const paymentFailure = currentCheckoutWorkflow?.state?.paymentFailure;
  // The order is closing, and its payment is being cancelled
  const isClosing = paymentFailure?.retryable === false;

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();

    if (disabled || isLoading || isClosing || !stripe || !elements) {
      // Stripe.js hasn't yet loaded.
      // Make sure to disable form submission until Stripe.js has loaded.
      return;
    }

    setIsLoading(true);
    setMessage(null);
    const orderId =
      currentCheckoutWorkflow?.result?.orderId ??
      currentCheckoutWorkflow?.state?.orderId;

    try {
      const { error } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: `${window.location.origin}/order/${orderId}/summary`,
        },
      });

      // This point will only be reached if there is an immediate error when
      // confirming the payment. Otherwise, your customer will be redirected to
      // your `return_url`. For some payment methods like iDEAL, your customer will
      // be redirected to an intermediate site first to authorize the payment, then
      // redirected to the `return_url`.
      if (error.type === "card_error" || error.type === "validation_error") {
        setMessage(error.message || "An unexpected error occurred.");
      } else {
        setMessage("An unexpected error occurred.");
      }
    } catch {
      setMessage(
        "Couldn’t verify the payment. Check your order history before retrying.",
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form id="payment-form" onSubmit={handleSubmit} className="space-y-6">
      <PaymentElement id="payment-element" className="mb-8" />
      <button
        type="submit"
        disabled={disabled || isLoading || isClosing || !stripe || !elements}
        id="submit"
        className="min-h-12 w-full rounded-xl bg-teal-700 px-4 font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isLoading ? "Processing…" : `Pay ${total}`}
      </button>
      {/* Stripe's answer, or the workflow's after a redirect to the bank */}
      {(message || paymentFailure) && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-900/20"
        >
          <p role="alert" className="text-red-600 text-sm dark:text-red-400">
            {isClosing
              ? "This order can't take another payment."
              : (message ??
                (paymentFailure && paymentFailureMessage(paymentFailure)))}
          </p>
        </motion.div>
      )}
    </form>
  );
};
