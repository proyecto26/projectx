import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import axios, { isAxiosError } from "axios";
import { useEffect, useRef } from "react";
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
  const queryClient = useQueryClient();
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

  // The cache keeps the pages of an earlier visit, but the loader knows which
  // backend answers now: a cursor is useless while the search service is down
  useEffect(() => {
    if (!firstPage) return;
    const queryKey = [PRODUCT_SEARCH_QUERY_KEY, search, category];
    const cached = queryClient.getQueryData<InfiniteData<SearchPage>>(queryKey);
    if (cached?.pages[0]?.degraded === firstPage.degraded) return;
    let replaced = false;
    // A page still on its way would bring the old list back
    void queryClient.cancelQueries({ queryKey, exact: true }).then(() => {
      if (!replaced)
        queryClient.setQueryData(queryKey, {
          pages: [firstPage],
          pageParams: [{}],
        });
    });
    return () => {
      replaced = true;
    };
  }, [queryClient, firstPage, search, category]);

  const shown = JSON.stringify([search, category]);
  const current = useRef(shown);
  useEffect(() => {
    current.current = shown;
  }, [shown]);

  /** An expired search runs again, so every page comes from one ranking */
  const loadMore = async () => {
    const { error } = await query.fetchNextPage();
    if (!isExpired(error) || current.current !== shown) return;
    const { isSuccess } = await query.refetch();
    // By now the shopper may be looking at another search
    if (isSuccess && current.current === shown) await query.fetchNextPage();
  };

  return { ...query, loadMore };
};
