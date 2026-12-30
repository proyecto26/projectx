import { storeMeta } from "@/config/store";
import { AdminDashboardPage } from "@/pages/admin/Dashboard";
import { adminOrders } from "@/services/admin-orders.server";
import type { Route } from "./+types/index";

export const meta = storeMeta("Admin Dashboard");

export async function loader({ request }: Route.LoaderArgs) {
  const api = await adminOrders(request);
  const [stats, recent] = await Promise.all([
    api.stats(),
    api.list({ limit: 5 }),
  ]);
  return { stats, recent };
}
export default function Index({ loaderData }: Route.ComponentProps) {
  return <AdminDashboardPage {...loaderData} />;
}
