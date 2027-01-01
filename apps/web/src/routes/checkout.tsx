import { WorkflowClientError } from "@proyecto26/temporal-workflow-client";
import { useEffect, useRef, useState } from "react";
import {
  data,
  Form,
  isRouteErrorResponse,
  redirectDocument,
  useLocation,
  useRouteError,
} from "react-router";
import { useCart } from "react-use-cart";
import { useAuthenticityToken } from "remix-utils/csrf/react";
import invariant from "tiny-invariant";
import { storeMeta } from "@/config/store";
import { getAuthSession } from "@/cookies/auth.server";
import { csrf } from "@/cookies/session.server";
import { CheckoutPage, CheckoutUnavailable } from "../pages/CheckoutPage";
import {
  clearAddressDraft,
  readAddressDraft,
  saveAddressDraft,
} from "../pages/checkout/addressDraft";
import { ShippingForm } from "../pages/checkout/ShippingForm";
import expiredCheckoutStyles from "../pages/expired-checkout.css?url";

import { useOrderWorkflow } from "../providers";
import type { Route } from "./+types/checkout";

export const meta = storeMeta("Checkout", "Complete your purchase securely.");

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const loader = async ({ params, request }: Route.LoaderArgs) => {
  invariant(params?.referenceId, "referenceId is required");
  const { referenceId } = params;
  // It ends up in authenticated requests to the API
  if (!UUID_PATTERN.test(referenceId)) {
    throw new Response("Order not found", { status: 404 });
  }
  const session = await getAuthSession(request);
  if (!session.getAuthAccessToken())
    throw redirectDocument(`/login?checkout=${referenceId}`);
  return {
    referenceId,
    email: session.getAuthUser()?.email,
  };
};

// Clear the expired identity before login so cached workflows from the old
// session cannot resume while the buyer requests a new code.
export async function action({ request, params }: Route.ActionArgs) {
  const { referenceId } = params;
  if (!UUID_PATTERN.test(referenceId))
    throw new Response(null, { status: 404 });
  const form = await request.formData();
  if (request.method !== "POST" || form.get("intent") !== "sign-in")
    throw new Response(null, { status: 400 });
  try {
    await csrf.validate(form, request.headers);
  } catch {
    return data({ expiredForm: true }, { status: 403 });
  }
  const session = await getAuthSession(request);
  return redirectDocument(`/login?checkout=${referenceId}`, {
    status: 303,
    headers: { "Set-Cookie": await session.destroySession() },
  });
}

function ExpiredCheckout({ expiredForm = false } = {}) {
  const token = useAuthenticityToken();
  return (
    <section role="alert" className="mx-auto max-w-lg space-y-4 px-4 py-12">
      <link rel="stylesheet" href={expiredCheckoutStyles} />
      <h1 className="font-bold text-2xl">Your session expired</h1>
      <p>Sign in with the same account to return to this checkout.</p>
      {expiredForm && <p>Your form expired. Please try again.</p>}
      <Form method="post">
        <input type="hidden" name="csrf" value={token} />
        <button
          className="btn btn-primary min-h-11"
          name="intent"
          value="sign-in"
          type="submit"
        >
          Sign in to continue
        </button>
      </Form>
    </section>
  );
}

// A failed summary fetch belongs to the active checkout route.
export function ErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 401) {
    return <ExpiredCheckout />;
  }
  return <CheckoutUnavailable />;
}

export default function Checkout({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { key } = useLocation();
  if (actionData?.expiredForm) return <ExpiredCheckout expiredForm />;
  return <CheckoutAttempt key={key} {...loaderData} />;
}

// Scope lookup results and start guards to one navigation, including retries.
function CheckoutAttempt({
  referenceId,
  email,
}: {
  referenceId: string;
  email?: string;
}) {
  const { items, emptyCart } = useCart();
  // Get the workflow running for this order with that referenceId
  const workflow = useOrderWorkflow(referenceId);
  const hasOrder = !!(workflow.state || workflow.result);
  const workflowInitiatedRef = useRef(false);
  const findStartedRef = useRef(false);
  const { find } = workflow;
  // A finished order isn't kept here, so ask the backend before creating it
  const [lookup, setLookup] = useState<"pending" | "missing" | "found">(
    "pending",
  );
  const [lookupError, setLookupError] = useState<Error>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: It only runs once per page
  useEffect(() => {
    if (!workflow.isHydrated || findStartedRef.current) return;
    findStartedRef.current = true;
    if (!hasOrder && workflow.status === "error") {
      workflow.clearError();
    } else if (hasOrder || workflow.status !== "idle") {
      setLookup("found");
      return;
    }
    find().then(setLookup, setLookupError);
  }, [workflow.isHydrated]);

  // Clear the cart once the order exists, so a failure doesn't lose it
  const isOrderCreated = workflowInitiatedRef.current && !!workflow.result;
  useEffect(() => {
    if (isOrderCreated) emptyCart();
  }, [isOrderCreated, emptyCart]);

  // The order has its own copy of the address now
  useEffect(() => {
    if (hasOrder) clearAddressDraft();
  }, [hasOrder]);

  const error = workflow.error ?? lookupError;
  if (
    [error, workflow.cancelOrder.error].some(
      (cause) => cause instanceof WorkflowClientError && cause.status === 401,
    )
  ) {
    return <ExpiredCheckout />;
  }

  if (
    !error &&
    !hasOrder &&
    lookup === "missing" &&
    workflow.status === "idle" &&
    items.length > 0
  ) {
    return (
      <ShippingForm
        draft={readAddressDraft({ referenceId, email })}
        onDraft={(address) => saveAddressDraft({ referenceId, email }, address)}
        onContinue={(shippingAddress) => {
          if (workflowInitiatedRef.current) return;
          workflowInitiatedRef.current = true;
          void workflow.start({
            referenceId,
            shippingAddress,
            items: items.map((item) => ({
              productId: Number(item.id),
              quantity: item.quantity ?? 1,
            })),
          });
        }}
      />
    );
  }

  return (
    <CheckoutPage
      error={error}
      isLoading={
        !workflow.isHydrated ||
        workflow.status === "starting" ||
        (!hasOrder &&
          !lookupError &&
          workflow.status === "idle" &&
          lookup === "pending")
      }
      currentCheckoutWorkflow={workflow}
      cancelOrder={workflow.cancelOrder}
    />
  );
}
