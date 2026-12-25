import { setImmediate } from "node:timers/promises";

/**
 * The part of the HTTP response it reads. The response, not the request: a
 * request emits "close" as soon as its body is read.
 */
export type ClosableResponse = {
  readonly destroyed: boolean;
  readonly writableFinished: boolean;
  once(event: "close", listener: () => void): unknown;
};

/** Aborts when the client leaves before its answer */
export function clientGone(response?: ClosableResponse): AbortSignal {
  const gone = new AbortController();
  const leave = () => gone.abort(new Error("The client went away"));
  // Its "close" is already over when the client left during an inference
  if (response?.destroyed) leave();
  response?.once("close", () => {
    if (!response.writableFinished) leave();
  });
  return gone.signal;
}

/**
 * Call it before an inference that had to wait. The one before blocks the event
 * loop, so a timeout or a closed connection is only known two turns after it.
 */
export async function checkStillWanted(signal: AbortSignal) {
  await setImmediate();
  await setImmediate();
  signal.throwIfAborted();
}
