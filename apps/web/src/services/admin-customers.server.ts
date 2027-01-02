import { orderAPIUrl } from "@/config/app.config.server";
import {
  expiredSession,
  getAccessTokenOrRedirect,
} from "@/cookies/auth.server";
import { visitorHeaders } from "./visitor.server";

interface Customer {
  id: number;
  email: string;
  firstName: string | null;
  lastName: string | null;
  createdAt: string;
}
interface Page {
  total: number;
  limit: number;
}
interface Directory extends Page {
  customers: (Customer & { orderCount: number; lastOrderAt: string | null })[];
}
interface History extends Page {
  customer: Customer;
  orders: {
    id: number;
    createdAt: string;
    status: string;
    totalPrice: number;
  }[];
}

export async function loadCustomers(
  request: Request,
  {
    page,
    search,
    customer,
    history,
  }: { page: number; search: string; customer?: number; history: number },
) {
  const token = await getAccessTokenOrRedirect(request);
  const url = new URL(
    `${orderAPIUrl}/order/customers/admin${customer ? `/${customer}` : ""}`,
  );
  url.searchParams.set("page", String(customer ? history : page));
  if (!customer && search) url.searchParams.set("search", search);
  const response = await fetch(url, {
    headers: { ...visitorHeaders(request), Authorization: `Bearer ${token}` },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
    redirect: "error",
  }).catch(() => {
    throw new Response(null, { status: 502 });
  });
  if (response.status === 401) throw await expiredSession(request);
  if (!response.ok)
    throw new Response(null, {
      status: [400, 403, 404].includes(response.status) ? response.status : 502,
    });
  const result = await response.json();
  return customer
    ? { kind: "history" as const, ...(result as History) }
    : { kind: "directory" as const, ...(result as Directory) };
}
