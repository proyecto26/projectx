import { saveCookie } from "@projectx/ui";
import {
  LayoutDashboard,
  Moon,
  Package,
  ShoppingBag,
  Store,
  Sun,
  Users,
} from "lucide-react";
import {
  isRouteErrorResponse,
  Link,
  type LoaderFunction,
  NavLink,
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

const sections = [
  { title: "Dashboard", path: "/admin", icon: LayoutDashboard },
  { title: "Orders", path: "/admin/orders", icon: ShoppingBag },
  { title: "Products", path: "/admin/products", icon: Package },
  { title: "Customers", path: "/admin/customers", icon: Users },
];

function toggleTheme() {
  const html = document.documentElement;
  const next = html.dataset.theme === "dark" ? "light" : "dark";
  html.dataset.theme = next;
  saveCookie("theme", next);
}

export default function AdminLayout() {
  const store = useRouteLoaderData<typeof rootLoader>("root")?.store;
  return (
    <div className="min-h-dvh bg-slate-50 text-slate-950 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] dark:bg-slate-950 dark:text-slate-100">
      <aside className="border-slate-200 border-b bg-white p-3 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0 lg:p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <img
            alt=""
            className="size-10 object-contain"
            src={store?.logoPath || "/logo.svg"}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate font-bold text-lg tracking-tight">
              {store?.name}
            </div>
            <div className="text-slate-500 text-xs dark:text-slate-400">
              Administration
            </div>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="btn btn-ghost size-11 p-0"
          >
            <Moon className="size-5 dark:hidden" />
            <Sun className="hidden size-5 dark:block" />
          </button>
          <Link
            className="btn btn-ghost size-11 p-0 lg:hidden"
            aria-label="View storefront"
            to="/"
          >
            <Store className="size-5" />
          </Link>
        </div>
        <nav
          aria-label="Administration"
          className="mt-3 grid grid-cols-4 gap-1 lg:mt-10 lg:grid-cols-1 lg:gap-2"
        >
          {sections.map(({ title, path, icon: Icon }) => (
            <NavLink
              key={path}
              end
              to={path}
              className={({ isActive }) =>
                `flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl text-xs sm:flex-row sm:gap-2 sm:text-sm lg:justify-start lg:gap-3 lg:px-4 ${isActive ? "bg-teal-50 font-semibold text-teal-800 dark:bg-teal-950 dark:text-teal-200" : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"}`
              }
            >
              <Icon className="size-5" aria-hidden="true" />
              {title}
            </NavLink>
          ))}
        </nav>
        <Link
          className="mt-auto hidden items-center gap-3 rounded-xl px-4 py-3 font-medium text-sm hover:bg-slate-100 lg:flex dark:hover:bg-slate-800"
          to="/"
        >
          <Store className="size-5" />
          View storefront
        </Link>
      </aside>
      <main className="min-w-0">
        <Outlet />
      </main>
    </div>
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
