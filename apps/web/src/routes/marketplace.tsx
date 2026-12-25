import type { ProductDto } from "@projectx/models";
import axios from "axios";
import type { MetaFunction, ShouldRevalidateFunctionArgs } from "react-router";
import { useRevalidator } from "react-router";
import { productAPIUrl } from "@/config/app.config.server";
import { useProductSearch } from "@/hooks/useProductSearch";
import { useProducts } from "@/hooks/useProducts";
import { MarketplacePage } from "@/pages/MarketplacePage";
import {
  browseProducts,
  readCatalogFilters,
  searchProducts,
} from "@/services/catalog.server";
import type { CatalogPage, SearchPage } from "@/types/catalog";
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
  | { search: string; page: SearchPage | null }
  | { search?: undefined; page: CatalogPage | null }
);

export const loader = async ({
  request,
  url,
}: Route.LoaderArgs): Promise<LoaderData> => {
  const { signal } = request;
  const { category, search } = readCatalogFilters(url);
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

  try {
    if (search) {
      const [page, categories] = await Promise.all([
        searchProducts({ category, search }, signal),
        categoriesRequest,
      ]);
      return { page, categories, category, search };
    }
    const [page, categories] = await Promise.all([
      browseProducts({ category }, 1, signal),
      categoriesRequest,
    ]);
    return { page, categories, category };
  } catch (error) {
    console.error(
      "Marketplace loader error:",
      error instanceof Error ? error.message : error,
    );
    return { page: null, categories: [], category, search };
  }
};

/** The sort only reorders what is loaded, so it doesn't search again */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const sorted = ["search", "category"].every(
    (key) => currentUrl.searchParams.get(key) === nextUrl.searchParams.get(key),
  );
  return sorted && currentUrl.search !== nextUrl.search
    ? false
    : defaultShouldRevalidate;
}

export default function Index({ loaderData }: Route.ComponentProps) {
  return loaderData.search !== undefined ? (
    <SearchResults {...loaderData} />
  ) : (
    <Catalog {...loaderData} />
  );
}

function SearchResults({
  page,
  categories,
  category,
  search,
}: Extract<LoaderData, { search: string }>) {
  const revalidator = useRevalidator();
  const results = useProductSearch({ search, category, firstPage: page });
  const pages = results.data?.pages ?? [];
  const settledError = results.isError && !results.isFetching;

  return (
    <MarketplacePage
      products={pages.flatMap(({ products }) => products)}
      categories={categories}
      failed={!page || (settledError && !results.isFetchNextPageError)}
      loading={revalidator.state === "loading" || (!!page && results.isPending)}
      retry={() =>
        page ? void results.refetch() : void revalidator.revalidate()
      }
      more={results.hasNextPage}
      moreFailed={settledError && results.isFetchNextPageError}
      loadingMore={results.isFetching}
      loadMore={() => void results.loadMore()}
      total={pages[0]?.total ?? 0}
      totalIsCapped={pages[0]?.totalIsCapped}
      degraded={pages[0]?.degraded}
    />
  );
}

function Catalog({
  page,
  categories,
  category,
}: Extract<LoaderData, { search?: undefined }>) {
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
