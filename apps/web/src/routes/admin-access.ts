import { getAuthSession } from "@/cookies/auth.server";
import { canOpenDashboard } from "@/services/admin-orders.server";
import type { Route } from "./+types/admin-access";

// The browser asks after the page loads, so a slow Order service can't hold it.
export async function loader({ request }: Route.LoaderArgs) {
  const { getAuthAccessToken } = await getAuthSession(request);
  const isAdmin = await canOpenDashboard(request, getAuthAccessToken());
  return Response.json(
    { isAdmin },
    { headers: { "Cache-Control": "no-store" } },
  );
}
