import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import axios, { isAxiosError } from "axios";
import { useEffect, useRef } from "react";
import type { SearchPage, SearchPageParam } from "@/types/catalog";

/** The ID of the photo comes next, so its lists can be removed with it */
export const PRODUCT_SEARCH_QUERY_KEY = "product-search";

export const statusOf = (error: unknown) =>
  error instanceof Response
    ? error.status
    : isAxiosError(error)
      ? error.response?.status
      : undefined;

const isExpired = (error: unknown) => statusOf(error) === 410;

export const useProductSearch = ({
  params,
  firstPage,
  upload,
}: {
  /** What is searched, by text, product or photo. It identifies the list. */
  params: {
    search?: string;
    similar?: number;
    photo?: string;
    category?: string;
  };
  /** Page of the loader, null when it failed */
  firstPage?: SearchPage | null;
  /** Gets the first page of a photo, which the loader can't. Null without one. */
  upload?: ((signal: AbortSignal) => Promise<SearchPage>) | null;
}) => {
  const queryClient = useQueryClient();
  const { photo } = params;
  const shown = JSON.stringify(params);
  const query = useInfiniteQuery({
    queryKey: [PRODUCT_SEARCH_QUERY_KEY, photo, shown],
    queryFn: async ({ pageParam, signal }) => {
      if (upload && !("cursor" in pageParam)) return upload(signal);
      const { data } = await axios.get<SearchPage>("/catalog-search", {
        params: { ...params, ...pageParam },
        signal,
      });
      return data;
    },
    initialPageParam: {} as SearchPageParam | Record<string, never>,
    getNextPageParam: (lastPage) => lastPage.next,
    enabled: !!(firstPage || upload),
    // Coming back to the results of a photo must not send it again
    staleTime: upload ? Number.POSITIVE_INFINITY : 30000,
    ...(upload && { gcTime: Number.POSITIVE_INFINITY }),
    // A new ranking must not move the list while the shopper reads it
    refetchOnWindowFocus: false,
    retry: (failureCount, error) =>
      !upload && failureCount < 1 && !isExpired(error),
    ...(firstPage && {
      initialData: { pages: [firstPage], pageParams: [{}] },
    }),
  });

  // The cache keeps the pages of an earlier visit, but the loader knows what
  // answers now: a cursor is useless while the search service is down, or once
  // semantic search is off
  useEffect(() => {
    if (!firstPage) return;
    const queryKey = [PRODUCT_SEARCH_QUERY_KEY, photo, shown];
    const cached = queryClient.getQueryData<InfiniteData<SearchPage>>(queryKey);
    const [shownPage] = cached?.pages ?? [];
    const kind = ["mode", "degraded", "fallback"] as const;
    if (shownPage && kind.every((key) => shownPage[key] === firstPage[key]))
      return;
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
  }, [queryClient, firstPage, photo, shown]);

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
