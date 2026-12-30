import type { ProductDto } from "@projectx/models";
import axios from "axios";
import type { MetaFunction, ShouldRevalidateFunctionArgs } from "react-router";
import { useNavigation, useRevalidator } from "react-router";
import { productAPIUrl } from "@/config/app.config.server";
import { statusOf, useProductSearch } from "@/hooks/useProductSearch";
import { useProducts } from "@/hooks/useProducts";
import { useSemanticSearch } from "@/hooks/useSemanticSearch";
import { type CatalogProps, MarketplacePage } from "@/pages/MarketplacePage";
import { PhotoSubject, ProductSubject } from "@/pages/SearchSubject";
import { usePhoto } from "@/providers";
import {
  browseProducts,
  readCatalogFilters,
  readSimilar,
  searchProducts,
  similarProducts,
} from "@/services/catalog.server";
import type { CatalogPage, PriceOrder, SearchPage } from "@/types/catalog";
import type { Route } from "./+types/marketplace";

export const meta: MetaFunction = () => {
  return [
    { title: "ProjectX - Marketplace" },
    {
      name: "description",
      content:
        "Browse our wide selection of products in our online marketplace.",
    },
  ];
};

/** `page` is null when the first page couldn't be loaded */
type LoaderData = { categories: string[]; category?: string } & (
  | { kind: "browse"; page: CatalogPage | null; sort?: PriceOrder }
  | { kind: "text"; search: string; page: SearchPage | null }
  | {
      kind: "similar";
      similar: number;
      product: Pick<ProductDto, "name" | "imageUrl"> | null;
      page: SearchPage | null;
      status?: number;
    }
  // Only the browser has the photo, so it asks for the products
  | { kind: "photo"; photo: string; search?: string }
);

type LoaderDataOf<Kind> = Extract<LoaderData, { kind: Kind }>;

export const loader = async ({
  request,
  url,
}: Route.LoaderArgs): Promise<LoaderData> => {
  const { signal } = request;
  const { category, search, sort } = readCatalogFilters(url);
  const similar = readSimilar(url);
  const photo = url.searchParams.get("photo");
  // Only the filter list needs them, so products are shown without them
  const categoriesRequest = axios
    .get<string[]>(`${productAPIUrl}/product/categories`, {
      timeout: 5000,
      signal,
    })
    .then(({ data }) => (Array.isArray(data) ? data : []))
    .catch((error: unknown) => {
      console.error(
        "Categories error:",
        error instanceof Error ? error.message : error,
      );
      return [];
    });

  if (photo)
    return {
      kind: "photo",
      categories: await categoriesRequest,
      category,
      search,
      photo,
    };
  if (similar) {
    const [result, product, categories] = await Promise.all([
      similarProducts(similar, category, signal).then(
        (page) => ({ page }),
        (refused: unknown) => ({
          page: null,
          status: refused instanceof Response ? refused.status : undefined,
        }),
      ),
      // Without it, the results only lack their picture and name
      axios
        .get<ProductDto>(`${productAPIUrl}/product/${similar}`, {
          timeout: 5000,
          signal,
        })
        .then(({ data: { name, imageUrl } }) => ({ name, imageUrl }))
        .catch(() => null),
      categoriesRequest,
    ]);
    return {
      kind: "similar",
      ...result,
      categories,
      category,
      similar,
      product,
    };
  }
  try {
    if (search) {
      const [page, categories] = await Promise.all([
        searchProducts({ category, search }, signal),
        categoriesRequest,
      ]);
      return { kind: "text", page, categories, category, search };
    }
    const [page, categories] = await Promise.all([
      browseProducts({ category, sort }, 1, signal),
      categoriesRequest,
    ]);
    return { kind: "browse", page, categories, category, sort };
  } catch (error) {
    console.error(
      "Marketplace loader error:",
      error instanceof Error ? error.message : error,
    );
    const failed = { page: null, categories: [], category };
    return search
      ? { kind: "text", ...failed, search }
      : { kind: "browse", ...failed, sort };
  }
};

/** Browsing needs a fresh first page. Searches reuse the original session. */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const searching = ["search", "photo", "similar"].some((key) =>
    currentUrl.searchParams.get(key)?.trim(),
  );
  const sorted = ["search", "similar", "photo", "category"].every(
    (key) => currentUrl.searchParams.get(key) === nextUrl.searchParams.get(key),
  );
  return searching && sorted && currentUrl.search !== nextUrl.search
    ? false
    : defaultShouldRevalidate;
}

export default function Index({ loaderData }: Route.ComponentProps) {
  switch (loaderData.kind) {
    case "text":
      return <SearchResults {...loaderData} />;
    case "similar":
      return <SimilarResults {...loaderData} />;
    case "photo":
      return <PhotoResults {...loaderData} />;
    case "browse":
      return <Catalog {...loaderData} />;
  }
}

function useSearchList(search: Parameters<typeof useProductSearch>[0]) {
  const { firstPage } = search;
  const revalidator = useRevalidator();
  const results = useProductSearch(search);
  const pages = results.data?.pages ?? [];
  const settledError = results.isError && !results.isFetching;
  const list = {
    products: pages.flatMap(({ products }) => products),
    failed:
      firstPage === null || (settledError && !results.isFetchNextPageError),
    loading:
      revalidator.state === "loading" ||
      (firstPage !== null && results.isPending),
    retry: () =>
      firstPage === null
        ? void revalidator.revalidate()
        : void results.refetch(),
    more: results.hasNextPage,
    moreFailed: settledError && results.isFetchNextPageError,
    loadingMore: results.isFetching,
    loadMore: () => void results.loadMore(),
    total: pages[0]?.total ?? 0,
    totalIsCapped: pages[0]?.totalIsCapped,
    ranked: !!pages[0] && pages[0].mode !== "lexical",
    degraded: pages[0]?.degraded,
    suggestionsOnly: pages[0]?.suggestionsOnly,
  } satisfies Partial<CatalogProps>;
  const status = statusOf(results.error);
  // A refused first page ends the list, also while it is asked for again. An
  // expired one (410) stays until its replacement arrives.
  const refused =
    results.isError && !results.isFetchNextPageError && status !== 410;
  const ended: Partial<CatalogProps> = {
    ...((refused || firstPage === null) && { products: [], more: false }),
    ...(refused && results.isFetching && { loading: true }),
  };
  return { list, status, ended };
}

function SearchResults({
  page,
  categories,
  category,
  search,
}: LoaderDataOf<"text">) {
  const { list } = useSearchList({
    params: { search, category },
    firstPage: page,
  });
  return <MarketplacePage {...list} categories={categories} />;
}

const SIMILAR_FAILURES: Record<number, string> = {
  404: "This product is no longer available.",
  409: "This product isn’t ready to compare yet. Try again in a few minutes.",
};

function SimilarResults({
  page,
  status,
  product,
  categories,
  category,
  similar,
}: LoaderDataOf<"similar">) {
  const {
    list,
    status: later,
    ended,
  } = useSearchList({
    params: { similar, category },
    firstPage: page,
  });
  const failed = status ?? later;
  return (
    <MarketplacePage
      {...list}
      {...ended}
      title={product ? `Similar to ${product.name}` : "Similar products"}
      subject={
        product && (
          <ProductSubject
            id={similar}
            {...product}
            found={(ended.products ?? list.products).length > 0}
          />
        )
      }
      emptyText="No similar products found"
      categories={categories}
      failure={
        (failed && SIMILAR_FAILURES[failed]) ||
        "Similar products are unavailable right now."
      }
      retry={failed === 404 ? undefined : list.retry}
    />
  );
}

const MEGABYTE = 1024 * 1024;

function linkFailure(status?: number) {
  switch (status) {
    case 400:
    case 413:
      return "Use an HTTPS product link up to 2 KB without a username, password or custom port.";
    case 401:
      return "Log in to search by product link.";
    case 422:
      return "We couldn’t find a usable image on that page. Try another link or a photo.";
    case 429:
      return "Image search is busy. Try again in a moment.";
    default:
      return "Product link search is unavailable right now.";
  }
}

async function searchLink(
  url: string,
  category: string | undefined,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ page: "1" });
  if (category) params.set("category", category);
  const path = `/photo-search?${params}`;
  const options = { signal, redirect: "error", mode: "same-origin" } as const;
  // An open tab may have lost its session or the feature since rendering.
  const probe = await fetch(path, options);
  if (probe.status !== 204)
    throw new Response(null, { status: probe.ok ? 503 : probe.status });
  const response = await fetch(path, {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!response.ok) throw new Response(null, { status: response.status });
  if (!response.headers.get("Content-Type")?.startsWith("application/json"))
    throw new Response(null, { status: 503 });
  return response.json() as Promise<SearchPage>;
}

/** The first three need another photo, so there is nothing to try again */
const photoFailure = (status: number | undefined, maxBytes: number) => {
  switch (status) {
    case 401:
      return "Log in to search by photo.";
    case 413:
      return `This photo is too large. Use one of up to ${maxBytes / MEGABYTE} MB and 40 megapixels.`;
    case 415:
      return "This file can’t be searched. Use a JPEG, PNG or WebP photo without animation.";
    case 422:
      return "This photo can’t be read. Choose another one.";
    case 429:
      return "Image search is busy. Try again in a moment.";
    default:
      return "Image search is unavailable right now.";
  }
};

function PhotoResults({
  photo: id,
  search,
  categories,
  category,
}: LoaderDataOf<"photo">) {
  const { photo } = usePhoto();
  const { location: next } = useNavigation();
  const revalidator = useRevalidator();
  const semanticSearch = useSemanticSearch();
  const maxBytes = semanticSearch?.imageMaxBytes ?? 0;
  const byLink = id.startsWith("link-");
  const enabled = byLink ? semanticSearch?.pageSearch : !!semanticSearch;
  const { input, refused } =
    enabled && photo?.id === id
      ? photo
      : { input: undefined, refused: undefined };
  const { list, status, ended } = useSearchList({
    params: { photo: id, search, category },
    upload:
      input && !refused
        ? async (signal) => {
            try {
              if (typeof input === "string")
                return await searchLink(input, category, signal);
              await axios.get("/photo-search", {
                signal,
                // Not the login page of a proxy
                validateStatus: (code) => code === 204,
              });
              const { data } = await axios.post<SearchPage>(
                "/photo-search",
                input,
                {
                  params: { category, search },
                  headers: { "Content-Type": input.type },
                  signal,
                },
              );
              return data;
            } catch (error) {
              // Signed out, or semantic search is off: the root loader says so
              // to the whole page
              const code = statusOf(error);
              if (code === 401 || code === 404) void revalidator.revalidate();
              throw error;
            }
          }
        : null,
  });
  const failure = refused ?? status;
  // A photo just picked arrives before its page
  const arriving =
    !!photo && new URLSearchParams(next?.search).get("photo") === photo.id;
  const missing = !input && !arriving;
  return (
    <MarketplacePage
      {...list}
      {...ended}
      // The page can outlive its photo for a moment
      {...(!input && { products: [], more: false })}
      title={
        byLink
          ? "Results for your product link"
          : search
            ? `Results for your photo and “${search}”`
            : "Results for your photo"
      }
      subject={
        enabled && (
          <PhotoSubject byLink={byLink} missing={missing} search={search} />
        )
      }
      degradedText="We couldn’t compare your photo. Showing results for your words only."
      waiting={missing}
      loadingText={
        byLink
          ? "Comparing the product image with the catalog…"
          : "Comparing your photo with the catalog. This can take 10 seconds or more…"
      }
      categories={categories}
      failed={!enabled || !!refused || (!!input && list.failed)}
      failure={byLink ? linkFailure(failure) : photoFailure(failure, maxBytes)}
      loading={!!input && !refused && !!(ended.loading ?? list.loading)}
      retry={
        !enabled ||
        (failure && [400, 401, 404, 413, 415, 422].includes(failure))
          ? undefined
          : list.retry
      }
    />
  );
}

function Catalog({ page, categories, category, sort }: LoaderDataOf<"browse">) {
  const revalidator = useRevalidator();
  const {
    data: productsData,
    refetch,
    isError,
    isFetchNextPageError,
    isPending,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useProducts({
    total: page?.total,
    sort,
    enabled: !!page,
    initialData: page?.products.map((product: ProductDto) => ({
      ...product,
      createdAt: new Date(product.createdAt),
      updatedAt: new Date(product.updatedAt),
    })),
    category,
  });
  const moreFailed = isFetchNextPageError && !isFetchingNextPage;

  return (
    <MarketplacePage
      products={productsData?.pages.flatMap(({ products }) => products) ?? []}
      categories={categories}
      failed={!page || (isError && !isFetchNextPageError)}
      loading={revalidator.state === "loading" || (!!page && isPending)}
      retry={() => (page ? void refetch() : void revalidator.revalidate())}
      more={hasNextPage}
      moreFailed={moreFailed}
      loadingMore={isFetchingNextPage}
      loadMore={() => void fetchNextPage()}
      total={productsData?.pages[0]?.total ?? page?.total ?? 0}
    />
  );
}
