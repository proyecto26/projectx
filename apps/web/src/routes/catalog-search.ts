import {
  readCatalogFilters,
  readPageNumber,
  searchFallback,
  searchNextPage,
  searchProducts,
} from "@/services/catalog.server";
import type { Route } from "./+types/catalog-search";

// Keep the search service private: it has no authentication of its own.
export async function loader({ request, url }: Route.LoaderArgs) {
  const { signal } = request;
  const cursor = url.searchParams.get("cursor");
  if (cursor) return Response.json(await searchNextPage(cursor, signal));

  const filters = readCatalogFilters(url);
  const page = readPageNumber(url);
  if (!filters.search) throw new Response(null, { status: 400 });
  try {
    return Response.json(
      page > 1
        ? await searchFallback(filters, page, signal)
        : await searchProducts(
            filters,
            signal,
            url.searchParams.has("suggest"),
          ),
    );
  } catch {
    throw new Response(null, { status: 502 });
  }
}
