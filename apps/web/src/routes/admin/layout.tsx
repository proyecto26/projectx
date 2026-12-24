import {
  isRouteErrorResponse,
  Link,
  type LoaderFunction,
  Outlet,
  useRouteError,
  useRouteLoaderData,
} from "react-router";

import { getAccessTokenOrRedirect } from "@/cookies/auth.server";
import PageLayout from "@/pages/PageLayout";
import type { loader as rootLoader } from "../../root";

export const loader: LoaderFunction = async ({ request }) => {
  await getAccessTokenOrRedirect(request);
  return null;
};

export default function AdminLayout() {
  const data = useRouteLoaderData<typeof rootLoader>("root");
  const { user, isAuthenticated } = data ?? {};
  return (
    <PageLayout email={user?.email} isAuthenticated={isAuthenticated}>
      <Outlet />
    </PageLayout>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  return (
    <PageLayout>
      <div
        role="alert"
        className="mx-auto max-w-lg space-y-5 rounded-box border border-base-300 p-6"
      >
        <h1 className="font-semibold text-xl">
          {status === 403
            ? "Administrator access required"
            : status === 404
              ? "Order not found"
              : status === 400
                ? "Invalid filters"
                : "Unable to load orders"}
        </h1>
        {status >= 500 && (
          <p>Check the order status before retrying any changes.</p>
        )}
        <Link
          className="btn btn-primary"
          to={status === 403 ? "/" : "/admin/orders"}
        >
          {status === 403 ? "Return home" : "Reload orders"}
        </Link>
      </div>
    </PageLayout>
  );
}
