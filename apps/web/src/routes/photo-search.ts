import { pageSearch, semanticSearch } from "@/config/app.config.server";
import { getAuthSession } from "@/cookies/auth.server";
import { readCatalogFilters } from "@/services/catalog.server";
import { searchByPhoto } from "@/services/photo-search.server";
import type { Route } from "./+types/photo-search";

/** A photo takes seconds of inference, so it is only for signed-in shoppers */
async function requireShopper(request: Request) {
  const refuse = (status: number) =>
    new Response(null, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  if (
    !semanticSearch ||
    (!pageSearch && new URL(request.url).searchParams.has("page"))
  )
    throw refuse(404);
  const session = await getAuthSession(request);
  const id = session.getAuthUser()?.id;
  if (
    !session.getAuthAccessToken() ||
    !id ||
    !Number.isSafeInteger(id) ||
    id < 1
  )
    throw refuse(401);
  return id;
}

/** Asked before each upload: an open tab doesn't know what changed meanwhile */
export async function loader({ request }: Route.LoaderArgs) {
  await requireShopper(request);
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}

// Links and photos share the same signed-in gateway and quota.
export async function action({ request, url }: Route.ActionArgs) {
  const shopper = await requireShopper(request);
  return Response.json(
    await searchByPhoto(request, shopper, readCatalogFilters(url)),
    { headers: { "Cache-Control": "no-store" } },
  );
}
