import { storeSettings } from "@projectx/email";
import { SEARCH_IMAGE_MAX_BYTES, type UserDto } from "@projectx/models";
import type React from "react";
import { useEffect, useEffectEvent } from "react";
import {
  data,
  isRouteErrorResponse,
  Links,
  type LinksFunction,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  type ShouldRevalidateFunction,
  useRevalidator,
  useRouteError,
  useRouteLoaderData,
} from "react-router";
import { ToastContainer } from "react-toastify";
import { AuthenticityTokenProvider } from "remix-utils/csrf/react";
import { canOpenDashboard } from "@/services/admin-orders.server";
import type { Route } from "./+types/root";
import { pageSearch, semanticSearch } from "./config/app.config.server";
import { getEnv } from "./config/env.server";
import { THEME } from "./constants";
import { getAuthSession } from "./cookies/auth.server";
import { csrf } from "./cookies/session.server";
import {
  PhotoSearchProvider,
  WorkflowsProvider,
  withAuthProvider,
  withCartProvider,
  withQueryClientProvider,
} from "./providers";
import "./styles.css"; // Import global styles here

export const meta: Route.MetaFunction = ({ loaderData }) => [
  {
    title: loaderData?.store.name ?? "Store",
  },
];

export const links: LinksFunction = () => [
  {
    rel: "manifest",
    href: "/manifest.webmanifest",
    crossOrigin: "use-credentials",
  },
  { rel: "icon", href: "/favicon.ico", sizes: "16x16 32x32 48x48" },
  { rel: "apple-touch-icon", href: "/buyer-180.png" },
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  {
    rel: "preconnect",
    href: "https://fonts.gstatic.com",
    crossOrigin: "anonymous",
  },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,100..900;1,14..32,100..900&display=swap",
  },
];

// A rejected form needs a fresh authenticity token before the next attempt.
export const shouldRevalidate: ShouldRevalidateFunction = ({
  actionStatus,
  defaultShouldRevalidate,
}) => actionStatus === 403 || defaultShouldRevalidate;

export const loader = async ({ request }: Route.LoaderArgs) => {
  const [csrfToken, cookieHeader] = await csrf.commitToken(request);
  const theme = request.headers.get("Cookie")?.includes("theme=dark")
    ? THEME.DARK
    : THEME.LIGHT;
  const { getAuthUser, getAuthAccessToken, expiresIn } =
    await getAuthSession(request);
  const accessToken = getAuthAccessToken();
  const user = getAuthUser();
  return data(
    {
      user,
      store: storeSettings,
      isAdmin: await canOpenDashboard(request, accessToken),
      theme,
      csrfToken,
      accessToken,
      ENV: getEnv(),
      isAuthenticated: !!accessToken,
      expiresIn,
      semanticSearch: semanticSearch
        ? { imageMaxBytes: SEARCH_IMAGE_MAX_BYTES, pageSearch }
        : null,
    },
    {
      headers: {
        ...(cookieHeader ? { "Set-Cookie": cookieHeader } : {}),
      },
    },
  );
};

export function Layout({ children }: { children: React.ReactNode }) {
  const data = useRouteLoaderData<typeof loader>("root");
  useEffect(() => {
    if (
      import.meta.env.PROD &&
      window.isSecureContext &&
      "serviceWorker" in navigator
    ) {
      navigator.serviceWorker
        .register("/buyer-sw.js")
        .catch(() => console.warn("Offline recovery unavailable"));
    }
  }, []);
  const { theme, ENV } = data ?? {};
  return (
    <html lang="en" data-theme={theme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta
          name="color-scheme"
          content={theme === THEME.DARK ? "dark light" : "light dark"}
        />
        <meta name="theme-color" content="#0f766e" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ToastContainer />
        {ENV && (
          <script
            suppressHydrationWarning
            // biome-ignore lint/security/noDangerouslySetInnerHtml: Needed to inject ENV global
            dangerouslySetInnerHTML={{
              // biome-ignore lint/complexity/noUselessStringRaw: String.raw used for syntax highlighting
              __html: String.raw`
                window.ENV = ${JSON.stringify(ENV)};
              `,
            }}
          />
        )}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

type AppProps = {
  csrfToken: string;
  accessToken: string;
  email?: UserDto["email"];
};

function App({ csrfToken, email, accessToken }: AppProps) {
  // Connect Temporal workflows to your app
  return (
    <WorkflowsProvider accessToken={accessToken} email={email}>
      <AuthenticityTokenProvider token={csrfToken}>
        {/* Another person on this device must not find the photo with Back */}
        <PhotoSearchProvider key={email}>
          <Outlet />
        </PhotoSearchProvider>
      </AuthenticityTokenProvider>
    </WorkflowsProvider>
  );
}

// Compose providers in the correct order
const AppWithProviders = withQueryClientProvider(
  withAuthProvider(withCartProvider(App)),
);

export default function ({ loaderData }: Route.ComponentProps) {
  const { user, expiresIn, ...props } = loaderData;
  const { revalidate } = useRevalidator();
  const refresh = useEffectEvent(() => {
    void revalidate();
  });
  // A tab can stay open past expiry. Use the remaining server lifetime to
  // avoid depending on the shopper’s clock. Revalidate loaders, never actions.
  useEffect(() => {
    if (expiresIn === undefined) return;
    const timer = window.setTimeout(
      () => refresh(),
      Math.min(expiresIn, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [expiresIn]);
  return <AppWithProviders {...props} email={user?.email} />;
}

export const ErrorBoundary = () => {
  const error = useRouteError();
  const missing = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="buyer">
      <div className="mx-auto flex min-h-dvh max-w-lg flex-col items-start justify-center gap-4 px-5 py-12">
        <h1 className="font-bold text-3xl tracking-tight">
          {missing ? "Page not found" : "We couldn’t load this page"}
        </h1>
        <p className="text-(--muted-foreground)">
          {missing
            ? "Check the address or browse the marketplace."
            : "Try again in a moment or return to the marketplace."}
        </p>
        <a
          className="buyer-action inline-flex items-center rounded-xl px-5 font-semibold"
          href="/marketplace"
        >
          Back to marketplace
        </a>
      </div>
    </main>
  );
};
