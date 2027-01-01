import axios from "axios";
import { orderAPIUrl } from "@/config/app.config.server";
import {
  expiredSession,
  getAccessTokenOrRedirect,
} from "@/cookies/auth.server";
import type {
  AdminOrderCountsDto,
  AdminOrderDetailDto,
  AdminOrderListQueryDto,
  AdminOrderListResponseDto,
  AdminStatsDto,
} from "../types/admin-orders";
import { visitorHeaders } from "./visitor.server";

/** Menu visibility only. Every admin request still goes through both guards. */
export async function canOpenDashboard(request: Request, token: string) {
  if (!token) return false;
  try {
    const response = await fetch(`${orderAPIUrl}/order/orders/admin/access`, {
      method: "HEAD",
      headers: { ...visitorHeaders(request), Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(1200)]),
      redirect: "error",
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

export async function adminOrders(request: Request) {
  const token = await getAccessTokenOrRedirect(request);
  const client = axios.create({
    baseURL: `${orderAPIUrl}/order/orders/admin/`,
    headers: { ...visitorHeaders(request), Authorization: `Bearer ${token}` },
    timeout: 10000,
    signal: request.signal,
  });
  client.interceptors.response.use(undefined, async (error: unknown) => {
    const status = axios.isAxiosError(error)
      ? error.response?.status
      : undefined;
    if (status === 401) throw await expiredSession(request);
    throw new Response(null, {
      status: status && [400, 403, 404, 409].includes(status) ? status : 502,
    });
  });
  return {
    stats: async () => (await client.get<AdminStatsDto>("stats")).data,
    counts: async () => (await client.get<AdminOrderCountsDto>("counts")).data,
    list: async (params: AdminOrderListQueryDto) =>
      (await client.get<AdminOrderListResponseDto>("list", { params })).data,
    detail: async (id: number) =>
      (await client.get<AdminOrderDetailDto>(String(id))).data,
    update: async (id: number, status: "Shipped" | "Delivered") =>
      (await client.patch<AdminOrderDetailDto>(`${id}/status`, { status }))
        .data,
    refund: async (id: number, intent: "refund" | "checkRefund") =>
      (
        await client.post<{ status: "Refunded" | "Pending" }>(
          `${id}/refund${intent === "checkRefund" ? "/check" : ""}`,
        )
      ).data,
    recordRepayment: async (id: number) => {
      await client.post(`${id}/refund/repaid`);
    },
    cancel: async (id: number) => {
      await client.post(`${id}/cancel`);
    },
  };
}
