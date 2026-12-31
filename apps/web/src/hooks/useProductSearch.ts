import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import axios, { isAxiosError } from "axios";
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import {
  priceOrder,
  type SearchPage,
  type SearchPageParam,
} from "@/types/catalog";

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

  const [url] = useSearchParams();
  const sort = priceOrder(url);
  const source = query.data?.pages[0]?.next;
  const complete = query.data?.pages.at(-1)?.next === null;
  // A view has its own pages, leaving the recommended order (and the photo)
  // intact. A complete list can be sorted without another request.
  const active = !!sort && !!source && !complete;
  const ordered = useInfiniteQuery({
    queryKey: [
      PRODUCT_SEARCH_QUERY_KEY,
      photo,
      shown,
      sort,
      query.dataUpdatedAt,
    ],
    enabled: active && !!(firstPage || upload),
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await axios.get<SearchPage>("/catalog-search", {
        signal,
        params:
          "cursor" in pageParam
            ? { cursor: pageParam.cursor }
            : source && "cursor" in source
              ? { cursor: source.cursor, sort }
              : { ...params, sort, fallback: 1, ...pageParam },
      });
      return data;
    },
    initialPageParam: {} as SearchPageParam | Record<string, never>,
    getNextPageParam: (last) => last.next,
    staleTime: 30000,
    refetchOnWindowFocus: false,
    retry: (count, error) => count < 1 && !isExpired(error),
  });

  const selected = active ? ordered : query;
  const current = useRef(shown);
  useEffect(() => {
    current.current = shown;
  }, [shown]);

  // Expiring the source while requesting a new price order requires a fresh
  // ranking. Bound that recovery to one attempt until a price page succeeds.
  const recovered = useRef<string | null>(null);
  const identity = JSON.stringify([shown, sort]);
  useEffect(() => {
    if (!active || ordered.isSuccess) recovered.current = null;
    if (
      !active ||
      !isExpired(ordered.error) ||
      recovered.current === identity ||
      query.isFetching ||
      query.isError
    )
      return;
    recovered.current = identity;
    void query.refetch();
  }, [
    active,
    identity,
    ordered.isSuccess,
    ordered.error,
    query.isFetching,
    query.isError,
    query.refetch,
  ]);

  const loadMore = async () => {
    const { error } = await selected.fetchNextPage();
    if (active || !isExpired(error) || current.current !== shown) return;
    const { isSuccess } = await query.refetch();
    // By now the shopper may be looking at another search
    if (isSuccess && current.current === shown) await query.fetchNextPage();
  };

  const data =
    sort && complete && query.data
      ? {
          ...query.data,
          pages: [
            {
              ...query.data.pages[0],
              next: null,
              products: query.data.pages
                .flatMap((page) => page.products)
                .sort(
                  (a, b) =>
                    (a.estimatedPrice - b.estimatedPrice) *
                      (sort === "asc" ? 1 : -1) || a.id - b.id,
                ),
            },
          ],
        }
      : selected.data;
  return {
    ...selected,
    data,
    loadMore,
    isFetching: selected.isFetching || query.isFetching,
    refetch:
      active && ordered.isError && !isExpired(ordered.error)
        ? ordered.refetch
        : query.refetch,
  };
};
