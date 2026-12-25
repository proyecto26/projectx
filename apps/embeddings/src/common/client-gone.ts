/**
 * The part of the HTTP response it reads. The response, not the request: a
 * request emits "close" as soon as its body is read.
 */
export type ClosableResponse = {
  readonly writableFinished: boolean;
  once(event: "close", listener: () => void): unknown;
};

/** Aborts when the client leaves before its answer */
export function clientGone(response?: ClosableResponse): AbortSignal {
  const gone = new AbortController();
  response?.once("close", () => {
    if (!response.writableFinished)
      gone.abort(new Error("The client went away"));
  });
  return gone.signal;
}
