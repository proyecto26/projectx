import { useInfiniteQuery } from "@tanstack/react-query";
import axios, { isAxiosError } from "axios";
import type { SearchPage, SearchPageParam } from "@/types/catalog";

const PRODUCT_SEARCH_QUERY_KEY = "product-search";

const isExpired = (error: unknown) =>
  isAxiosError(error) && error.response?.status === 410;

export const useProductSearch = ({
  search,
  category,
  firstPage,
}: {
  search: string;
  category?: string;
  /** Page of the loader, null when it failed */
  firstPage: SearchPage | null;
}) => {
  const query = useInfiniteQuery({
    queryKey: [PRODUCT_SEARCH_QUERY_KEY, search, category],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await axios.get<SearchPage>("/catalog-search", {
        params: { search, category, ...pageParam },
        signal,
      });
      return data;
    },
    initialPageParam: {} as SearchPageParam | Record<string, never>,
    getNextPageParam: (lastPage) => lastPage.next,
    enabled: !!firstPage,
    staleTime: 30000,
    // A new ranking must not move the list while the shopper reads it
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => failureCount < 1 && !isExpired(error),
    ...(firstPage && {
      initialData: { pages: [firstPage], pageParams: [{}] },
    }),
  });

  /** An expired search runs again, so every page comes from one ranking */
  const loadMore = async () => {
    const { error } = await query.fetchNextPage();
    if (!isExpired(error)) return;
    const { isSuccess } = await query.refetch();
    if (isSuccess) await query.fetchNextPage();
  };

  return { ...query, loadMore };
};
