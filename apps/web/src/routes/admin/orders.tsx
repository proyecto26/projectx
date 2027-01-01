import { data, type ShouldRevalidateFunctionArgs } from "react-router";
import { z } from "zod";
import { storeMeta } from "@/config/store";
import { csrf } from "@/cookies/session.server";
import { AdminOrdersPage } from "@/pages/admin/Orders";
import { adminOrders } from "@/services/admin-orders.server";
import type { Route } from "./+types/orders";

export const meta = storeMeta("Orders");
const id = z.coerce.number().int().positive().max(2147483647);
const querySchema = z.object({
  page: id.max(1000000).default(1),
  limit: id.max(100).default(10),
  status: z.string().default("all"),
  search: z.string().trim().max(100).default(""),
  order: id.optional(),
});

export async function loader({ request, url }: Route.LoaderArgs) {
  const api = await adminOrders(request);
  const filters = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!filters.success) throw new Response(null, { status: 400 });
  const { order, ...query } = filters.data;
  const [counts, list, detail] = await Promise.all([
    api.counts(),
    api.list(query),
    order ? api.detail(order) : null,
  ]);
  return { counts, list, query, detail };
}

const mutation = z.object({
  order: id,
  intent: z.enum([
    "Shipped",
    "Delivered",
    "cancel",
    "refund",
    "checkRefund",
    "repaid",
  ]),
});

export async function action({ request }: Route.ActionArgs) {
  const api = await adminOrders(request);
  const form = await request.formData();
  try {
    await csrf.validate(form, request.headers);
  } catch {
    return data(
      { error: "Your form expired. Review the order and try again." },
      { status: 403 },
    );
  }
  const parsed = mutation.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return data({ error: "Invalid order or action." }, { status: 400 });
  const { order, intent } = parsed.data;
  try {
    if (intent === "refund" || intent === "checkRefund") {
      const result = await api.refund(order, intent);
      return {
        order,
        message:
          result.status === "Refunded"
            ? "Full payment refunded."
            : "Refund pending. Shipping is on hold.",
      };
    }
    if (intent === "repaid") {
      await api.recordRepayment(order);
      return { order, message: "Repayment recorded." };
    }
    if (intent === "cancel") await api.cancel(order);
    else await api.update(order, intent);
    return {
      order,
      message:
        intent === "cancel"
          ? "Cancellation requested. Refresh to check the final payment outcome."
          : "Order saved.",
    };
  } catch (error) {
    if (!(error instanceof Response)) throw error;
    if (
      (intent === "refund" || intent === "checkRefund") &&
      [400, 409, 502].includes(error.status)
    ) {
      return data(
        {
          error:
            error.status === 409
              ? "Stripe already returned part of this payment. Return the rest in Stripe to cancel this order."
              : error.status === 400
                ? "Refund unavailable. Review the order and payment status before trying again."
                : "We couldn’t confirm the refund. Check the refund status before shipping.",
        },
        { status: error.status },
      );
    }
    if (error.status !== 400) throw error;
    return data(
      {
        error:
          "This order can’t be changed. Reload to check its current status.",
      },
      { status: 400 },
    );
  }
}
// A failed or uncertain refund response may still change the shipping hold.
export function shouldRevalidate({
  formData,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const intent = formData?.get("intent");
  return (
    intent === "refund" || intent === "checkRefund" || defaultShouldRevalidate
  );
}

export default function Orders({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return <AdminOrdersPage {...loaderData} result={actionData} />;
}
