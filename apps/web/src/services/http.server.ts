import isEmpty from "lodash/isEmpty";
import {
  expiredSession,
  getAccessTokenOrRedirect,
} from "../cookies/auth.server";
import { visitorHeaders } from "./visitor.server";

const DEFAULT_TIMEOUT = 4000;

export type HttpOptions = RequestInit & {
  timeout?: number;
  defaultResponse?: unknown;
  errorHandler?: (response: Response) => unknown;
};

async function httpRequest<T>(
  resource: string,
  options: HttpOptions = { timeout: DEFAULT_TIMEOUT },
  authenticatedRequest?: Request,
): Promise<T | undefined> {
  const { timeout, ...rest } = options;
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout || DEFAULT_TIMEOUT);
  try {
    const response = await fetch(resource, {
      ...rest,
      cache: "reload",
      headers,
      signal: controller.signal,
    });
    clearTimeout(id);
    if (authenticatedRequest && response.status === 401)
      throw await expiredSession(authenticatedRequest);
    if (!response.ok) {
      if (options.errorHandler) {
        options.errorHandler(response);
        return;
      }
      throw new Error(`${response.status}`);
    }
    const message = await response.text();
    return isEmpty(message) ? undefined : JSON.parse(message);
  } catch (error) {
    if (error instanceof Response) throw error;
    if (Object.hasOwn(rest, "defaultResponse")) {
      return rest.defaultResponse as T;
    }
    if (controller.signal.aborted) {
      throw new Error(
        `Server has not responded in ${timeout || DEFAULT_TIMEOUT} ms`,
      );
    }
    throw error;
  }
}

async function authRequest<T>(
  request: Request,
  resource: string,
  options: HttpOptions = { timeout: DEFAULT_TIMEOUT },
) {
  const accessToken = await getAccessTokenOrRedirect(request);
  const headers = new Headers(options.headers);
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }
  for (const [name, value] of Object.entries(visitorHeaders(request))) {
    headers.set(name, value);
  }
  options.headers = headers;
  return await httpRequest<T>(resource, options, request);
}

export { httpRequest, authRequest };
