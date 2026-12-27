import { semanticSearch } from "@/config/app.config.server";
import { getAuthSession } from "@/cookies/auth.server";
import { readCatalogFilters } from "@/services/catalog.server";
import { searchByPhoto } from "@/services/photo-search.server";
import type { Route } from "./+types/photo-search";

/** A photo takes seconds of inference, so it is only for signed-in shoppers */
async function refusal(request: Request) {
  if (!semanticSearch) return 404;
  const { getAuthAccessToken } = await getAuthSession(request);
  return getAuthAccessToken() ? undefined : 401;
}

/** Asked before each upload: an open tab doesn't know what changed meanwhile */
export async function loader({ request }: Route.LoaderArgs) {
  return new Response(null, {
    status: (await refusal(request)) ?? 204,
    headers: { "Cache-Control": "no-store" },
  });
}

// The body is the photo itself, so its size limit is exact
export async function action({ request, url }: Route.ActionArgs) {
  const status = await refusal(request);
  if (status) throw new Response(null, { status });
  return Response.json(
    await searchByPhoto(request, readCatalogFilters(url).category),
  );
}
