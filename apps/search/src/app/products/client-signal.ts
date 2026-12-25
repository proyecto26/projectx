import type { Response } from "express";

/**
 * Aborts when the client goes away. From the response, not the request: a
 * request closes once its body is read.
 */
export function clientSignal(response: Response): AbortSignal {
  const gone = new AbortController();
  if (response.destroyed) gone.abort();
  response.once("close", () => gone.abort());
  return gone.signal;
}
