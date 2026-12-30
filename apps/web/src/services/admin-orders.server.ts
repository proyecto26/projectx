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
      status: status === 403 || status === 404 || status === 400 ? status : 502,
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
    cancel: async (id: number) => {
      await client.post(`${id}/cancel`);
    },
  };
}
