import type { ProductDto } from "@projectx/models";
import { useInfiniteQuery } from "@tanstack/react-query";
import axios from "axios";

const PRODUCTS_QUERY_KEY = "products";
const MAX_RETRY_ATTEMPTS = 3;

type ProductsResponse = {
  products: ProductDto[];
  total: number;
};

export const useProducts = ({
  initialData = [] as ProductDto[],
  category,
  search,

  total,
  enabled = true,
}: {
  initialData?: ProductDto[];
  category?: string;
  search?: string;

  total?: number;
  enabled?: boolean;
}) => {
  return useInfiniteQuery<ProductsResponse>({
    queryKey: [PRODUCTS_QUERY_KEY, category, search],
    queryFn: async ({ pageParam = 1 }) => {
      const params = new URLSearchParams();
      params.set("page", String(pageParam));

      if (category) params.set("category", category);
      if (search) params.set("search", search);

      const response = await axios.get<ProductsResponse>(
        `/catalog-page?${params.toString()}`,
      );
      return response.data;
    },
    enabled: enabled && typeof window !== "undefined",
    staleTime: 30000,
    refetchOnWindowFocus: true,
    retry: (failureCount) => failureCount <= MAX_RETRY_ATTEMPTS,
    getNextPageParam: (lastPage, pages) => {
      const loadedCount = pages.reduce((sum, p) => sum + p.products.length, 0);
      if (lastPage.products.length && loadedCount < lastPage.total) {
        return pages.length + 1;
      }
      return undefined;
    },
    initialPageParam: 1,
    ...((!!initialData?.length || (enabled && total === 0)) && {
      initialData: {
        pages: [{ products: initialData, total: total ?? initialData.length }],
        pageParams: [1],
      },
    }),
  });
};
