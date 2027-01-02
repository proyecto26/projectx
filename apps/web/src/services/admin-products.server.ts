import type { ProductDto } from "@projectx/models";
import axios from "axios";
import { productAPIUrl } from "@/config/app.config.server";
import {
  expiredSession,
  getAccessTokenOrRedirect,
} from "@/cookies/auth.server";
import { visitorHeaders } from "./visitor.server";

export async function adminProducts(request: Request) {
  const token = await getAccessTokenOrRedirect(request);
  const api = axios.create({
    baseURL: `${productAPIUrl}/product/admin/products`,
    timeout: 10000,
    signal: request.signal,
    headers: { ...visitorHeaders(request), Authorization: `Bearer ${token}` },
  });
  api.interceptors.response.use(undefined, async (error: unknown) => {
    const status = axios.isAxiosError(error)
      ? error.response?.status
      : undefined;
    if (status === 401) throw await expiredSession(request);
    throw new Response(null, {
      status: status === 400 || status === 403 || status === 404 ? status : 502,
    });
  });
  return {
    list: async (params: { page: number; search?: string; status?: string }) =>
      (
        await api.get<{ products: ProductDto[]; total: number; limit: number }>(
          "",
          { params },
        )
      ).data,
    load: async (id: number) => (await api.get<ProductDto>(String(id))).data,
    changeStatus: async (id: number, status: string) =>
      (await api.patch<ProductDto>(`${id}/status`, { status })).data,
    save: async (
      id: number | undefined,
      entry: Pick<
        ProductDto,
        "name" | "category" | "estimatedPrice" | "description" | "imageUrl"
      > & { status: string },
    ) =>
      id
        ? (await api.put<ProductDto>(String(id), entry)).data
        : (await api.post<ProductDto>("", entry)).data,
  };
}
