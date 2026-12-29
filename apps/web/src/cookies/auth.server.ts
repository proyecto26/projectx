import { UserDto } from "@projectx/models";
import { plainToInstance } from "class-transformer";
import isEmpty from "lodash/isEmpty";
import isObject from "lodash/isObject";
import {
  createCookieSessionStorage,
  redirect,
  redirectDocument,
} from "react-router";

import { sessionSecret } from "../config/app.config.server";

const authStorage = createCookieSessionStorage({
  cookie: {
    name: "__auth",
    secure: process.env.NODE_ENV !== "development",
    secrets: [sessionSecret],
    sameSite: "lax",
    path: "/",
    httpOnly: true,
  },
});

const USER_KEY = "user";
const ACCESS_TOKEN_KEY = "accessToken";
const ERROR_KEY = "error";
const MESSAGE_KEY = "message";

// Only shorten the lifetime of the signed session. The API verifies the token.
// Opaque tokens have no known lifetime, so they get a browser-session cookie.
function tokenExpiry(token: string | undefined) {
  const parts = token?.split(".");
  if (parts?.length !== 3) return undefined;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1] ?? "", "base64url").toString(),
    );
    if (
      payload &&
      typeof payload === "object" &&
      "exp" in payload &&
      typeof payload.exp === "number" &&
      Number.isSafeInteger(payload.exp) &&
      payload.exp <= 8640000000000
    )
      return new Date(payload.exp * 1000);
  } catch {
    // Discard malformed JWTs left by older sessions.
  }
  return new Date(0);
}

export async function getAuthSession(request: Request) {
  const session = await authStorage.getSession(request.headers.get("Cookie"));
  const getAuthAccessToken = () =>
    session.get(ACCESS_TOKEN_KEY) as string | undefined;
  const token = getAuthAccessToken();
  const expires = tokenExpiry(token);
  if (!token || (expires && expires.getTime() <= Date.now())) {
    session.unset(USER_KEY);
    session.unset(ACCESS_TOKEN_KEY);
  }
  return {
    expiresIn:
      expires && getAuthAccessToken()
        ? Math.max(0, expires.getTime() - Date.now())
        : undefined,
    getAuthUser: () => {
      const user = session.get(USER_KEY);
      return isEmpty(user)
        ? undefined
        : (plainToInstance(UserDto, isObject(user) ? user : JSON.parse(user), {
            excludeExtraneousValues: true,
          }) as unknown as UserDto);
    },
    setAuthUser: (value: UserDto) => session.set(USER_KEY, value),
    getAuthAccessToken: () => getAuthAccessToken() ?? "",
    setAuthAccessToken: (accessToken: string) =>
      session.set(ACCESS_TOKEN_KEY, accessToken),
    getError: () => session.get(ERROR_KEY) as string | undefined,
    flashError: (error: string) => session.flash(ERROR_KEY, error),
    getMessage: () => session.get(MESSAGE_KEY) as string | undefined,
    flashMessage: (message: string) => session.flash(MESSAGE_KEY, message),
    clean: () => {
      session.unset(USER_KEY);
      session.unset(ACCESS_TOKEN_KEY);
      session.unset(ERROR_KEY);
      session.unset(MESSAGE_KEY);
    },
    commitSession: () =>
      authStorage.commitSession(session, {
        expires: tokenExpiry(getAuthAccessToken()),
      }),
    destroySession: () => authStorage.destroySession(session),
  };
}

export const logoutRedirect = async (request: Request) => {
  const { commitSession, clean, flashMessage } = await getAuthSession(request);
  clean();
  flashMessage("logout");
  return redirect("/login", {
    headers: {
      "Set-Cookie": await commitSession(),
    },
  });
};

// Rebuild the destination from known pages and filters. Never copy a full URL,
// a payment secret, or a form action into the login flow.
export function loginDestination(value: FormDataEntryValue | null) {
  if (typeof value !== "string") return;
  const [path, search] = value.split("?", 2);
  const params = new URLSearchParams(search);
  const keep = new URLSearchParams();
  let keys: string[];
  if (path === "/profile") keys = ["section"];
  else if (path === "/orders") keys = ["before"];
  else if (path === "/admin") keys = [];
  else if (path === "/admin/orders")
    keys = ["page", "limit", "order", "status", "search"];
  else if (path && /^\/order\/[1-9]\d{0,9}\/summary$/.test(path))
    keys = ["redirect_status"];
  else return;
  for (const key of keys) {
    const field = params.get(key);
    if (field) keep.set(key, field);
  }
  return keep.size ? `${path}?${keep}` : path;
}

export async function expiredSession(request: Request) {
  const url = new URL(request.url);
  // Checkout reads a receipt in the background. Its own sign-in screen
  // preserves the checkout reference and prevents a second purchase.
  if (
    /^\/order\/\d+\/summary\.data$/.test(url.pathname) &&
    url.searchParams.get("from") === "checkout"
  ) {
    return new Response(null, { status: 401 });
  }
  const returnTo = loginDestination(
    url.pathname.replace(/\.data$/, "") + url.search,
  );
  const session = await getAuthSession(request);
  return redirectDocument(
    returnTo ? `/login?${new URLSearchParams({ returnTo })}` : "/login",
    {
      status: request.method === "GET" ? 302 : 303,
      headers: { "Set-Cookie": await session.destroySession() },
    },
  );
}

export const getAccessTokenOrRedirect = async (request: Request) => {
  const { getAuthAccessToken } = await getAuthSession(request);
  const accessToken = getAuthAccessToken();
  if (!accessToken) {
    throw await expiredSession(request);
  }
  return accessToken;
};
