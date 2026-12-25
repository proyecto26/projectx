import { semanticSearch } from "@/config/app.config.server";
import { readCatalogFilters } from "@/services/catalog.server";
import { searchByPhoto } from "@/services/photo-search.server";
import type { Route } from "./+types/photo-search";

/** Asked before each upload: an open tab doesn't know the flag was turned off */
export function loader() {
  return new Response(null, {
    status: semanticSearch ? 204 : 404,
    headers: { "Cache-Control": "no-store" },
  });
}

// The body is the photo itself, so its size limit is exact
export async function action({ request, url }: Route.ActionArgs) {
  if (!semanticSearch) throw new Response(null, { status: 404 });
  return Response.json(
    await searchByPhoto(request, readCatalogFilters(url).category),
  );
}
