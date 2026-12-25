import { Outlet, useMatch, useRouteLoaderData } from "react-router";

import PageLayout from "../../pages/PageLayout";
import type { loader } from "../../root";

export default function RootLayout() {
  const catalog = useMatch("/marketplace");
  const profile = useMatch("/profile");
  const detail = useMatch("/product/:id");
  const data = useRouteLoaderData<typeof loader>("root");
  const { user, isAuthenticated } = data ?? {};
  return (
    <PageLayout
      buyer={!!(catalog || detail || profile)}
      email={user?.email}
      isAuthenticated={isAuthenticated}
    >
      <Outlet />
    </PageLayout>
  );
}
