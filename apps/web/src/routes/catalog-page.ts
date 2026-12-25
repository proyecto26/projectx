import {
  browseProducts,
  readCatalogFilters,
  readPageNumber,
} from "@/services/catalog.server";
import type { Route } from "./+types/catalog-page";

// Keep the product service private. Only public catalog reads cross this route.
export async function loader({ request, url }: Route.LoaderArgs) {
  const page = readPageNumber(url);
  try {
    return Response.json(
      await browseProducts(readCatalogFilters(url), page, request.signal),
    );
  } catch {
    throw new Response(null, { status: 502 });
  }
}
