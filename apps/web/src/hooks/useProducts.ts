import type { ProductDto } from "@projectx/models";
import { useInfiniteQuery } from "@tanstack/react-query";
import axios from "axios";
import type { CatalogPage, PriceOrder } from "@/types/catalog";

const PRODUCTS_QUERY_KEY = "products";
const MAX_RETRY_ATTEMPTS = 3;

export const useProducts = ({
  initialData = [] as ProductDto[],
  category,
  sort,
  total,
  enabled = true,
}: {
  initialData?: ProductDto[];
  category?: string;
  sort?: PriceOrder;
  total?: number;
  enabled?: boolean;
}) => {
  return useInfiniteQuery<CatalogPage>({
    queryKey: [PRODUCTS_QUERY_KEY, category, sort],
    queryFn: async ({ pageParam = 1, signal }) => {
      const params = new URLSearchParams();
      params.set("page", String(pageParam));

      if (category) params.set("category", category);
      if (sort) params.set("sort", sort);

      const response = await axios.get<CatalogPage>(
        `/catalog-page?${params.toString()}`,
        { signal },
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
