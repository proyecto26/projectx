import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { MAX_BLOB_BYTES } from "@projectx/embeddings/ingestion";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOriginDownloader } from "../src/app/activities/download-origin";

const { get, lookup } = vi.hoisted(() => ({ get: vi.fn(), lookup: vi.fn() }));
vi.mock("node:https", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:https")>()),
  get,
}));
vi.mock("node:dns", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns")>()),
  lookup,
}));

const url = "https://images.example.test/photo?private=secret";
const download = createOriginDownloader([
  "images.example.test",
  "127.0.0.1",
  "[::1]",
]);
const signal = new AbortController().signal;
afterEach(() => {
  vi.restoreAllMocks();
  get.mockReset();
  lookup.mockReset();
});

function setup(
  addresses = ["93.184.216.34"],
  chunks = [Buffer.from("fixture")],
) {
  const response = Object.assign(Readable.from(chunks), {
    statusCode: 200,
    complete: true,
    headers: {} as Record<string, string>,
  });
  const connected = vi.fn();
  lookup.mockImplementation((_host, _opts, cb) =>
    cb(
      null,
      addresses.map((address) => ({ address, family: 4 })),
    ),
  );
  get.mockImplementation((target: URL, options: RequestOptions, respond) => {
    const req = new EventEmitter();
    queueMicrotask(() =>
      options.lookup?.(target.hostname, { family: 4 }, (error, address) => {
        if (error) req.emit("error", error);
        else {
          connected(address);
          respond(response);
        }
      }),
    );
    return req;
  });
  return { response, connected };
}

it("connects to the validated answer once and keeps the TLS hostname", async () => {
  const { connected } = setup();
  expect(await download(url, signal)).toEqual(Buffer.from("fixture"));
  expect(get.mock.calls[0]?.[0].hostname).toBe("images.example.test");
  expect(get.mock.calls[0]?.[1]).toMatchObject({ family: 4, agent: false });
  expect(connected).toHaveBeenCalledWith("93.184.216.34");
  expect(lookup).toHaveBeenCalledTimes(1);
});
it.each([
  "not a url",
  "http://images.example.test",
  "https://images.example.test.other.test",
  "https://user@images.example.test",
  "https://images.example.test:8443",
  "https://127.0.0.1",
  "https://[::1]",
])("rejects unapproved origin %s before connecting", async (origin) => {
  await expect(download(origin, signal)).rejects.toThrow("origin_denied");
  expect(get).not.toHaveBeenCalled();
});
it.each([
  "10.0.0.1",
  "127.0.0.1",
  "169.254.1.1",
  "172.16.0.1",
  "192.168.1.2",
  "100.64.0.1",
  "::1",
  "198.18.0.1",
  "224.0.0.1",
])("rejects mixed responses containing %s", async (address) => {
  const { connected } = setup(["93.184.216.34", address]);
  await expect(download(url, signal)).rejects.toThrow("origin_denied");
  expect(connected).not.toHaveBeenCalled();
});

describe("redirects", () => {
  const start = "https://hub.test.co/a/photo";
  const follow = createOriginDownloader(["hub.test.co", "*.cdn.test.co"]);

  // Each location answers one request in order. The request after them gets the image.
  function setupRedirects(
    locations: (string | undefined)[],
    addresses: Record<string, string> = {},
  ) {
    const { response: image } = setup();
    const redirects = locations.map((location) =>
      Object.assign(Readable.from([Buffer.from("redirect body")]), {
        statusCode: 302,
        complete: true,
        headers: { location, "set-cookie": ["session=secret"] },
      }),
    );
    const responses = [...redirects, image];
    const connect = get.getMockImplementation();
    get.mockImplementation((target, options, respond) => {
      const response = responses[get.mock.calls.length - 1];
      return connect?.(target, options, () => respond(response));
    });
    lookup.mockImplementation((host, _options, done) =>
      done(null, [{ address: addresses[host] ?? "93.184.216.34", family: 4 }]),
    );
    return { redirects, image };
  }
  function requested() {
    return get.mock.calls.map(([target]) => String(target));
  }

  it("follows relative and cross-host locations without forwarding headers", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { redirects } = setupRedirects([
      "../b/photo?x=1",
      "//eu.cdn.test.co/photo",
      "https://us.aws.cdn.test.co/photo",
    ]);
    expect(await follow(start, signal)).toEqual(Buffer.from("fixture"));
    expect(requested()).toEqual([
      start,
      "https://hub.test.co/b/photo?x=1",
      "https://eu.cdn.test.co/photo",
      "https://us.aws.cdn.test.co/photo",
    ]);
    expect(lookup).toHaveBeenCalledTimes(4);
    expect(redirects.every(({ destroyed }) => destroyed)).toBe(true);
    for (const [, options] of get.mock.calls)
      expect(options.headers).toEqual({ "accept-encoding": "identity" });
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(new Set(get.mock.calls.map(([, { signal }]) => signal)).size).toBe(
      1,
    );
  });
  it.each([
    ["a loop", [start, start, start, start]],
    ["too many hops", ["/1", "/2", "/3", "/4"]],
  ])("stops %s after three redirects", async (_name, locations) => {
    const { redirects } = setupRedirects(locations);
    await expect(follow(start, signal)).rejects.toThrow("fetch_failed");
    expect(get).toHaveBeenCalledTimes(4);
    expect(redirects.every(({ destroyed }) => destroyed)).toBe(true);
  });
  it("rejects a redirect without a location", async () => {
    const { redirects } = setupRedirects([undefined]);
    await expect(follow(start, signal)).rejects.toThrow("fetch_failed");
    expect(redirects[0]?.destroyed).toBe(true);
  });
  it.each([
    "http://hub.test.co/photo",
    "https://other.test/photo",
    "https://evilcdn.test.co/photo",
    "https://user:pass@hub.test.co/photo",
    "https://hub.test.co:8443/photo",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/photo",
    "https://",
  ])("denies a redirect to %s before connecting", async (location) => {
    const { redirects } = setupRedirects([location]);
    await expect(follow(start, signal)).rejects.toThrow("origin_denied");
    expect(get).toHaveBeenCalledTimes(1);
    expect(redirects[0]?.destroyed).toBe(true);
  });
  it("denies a private address on the second hop", async () => {
    setupRedirects(["https://us.cdn.test.co/photo"], {
      "us.cdn.test.co": "10.0.0.1",
    });
    await expect(follow(start, signal)).rejects.toThrow("origin_denied");
    expect(lookup).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["cancellation", "AbortError"],
    ["the deadline", "fetch_timeout"],
  ])("interrupts a pending second hop on %s", async (cause, expected) => {
    const cancel = new AbortController();
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const { redirects } = setupRedirects(["/stalled"]);
    const connect = get.getMockImplementation();
    get.mockImplementation((target, options, respond) => {
      if (get.mock.calls.length === 1)
        return connect?.(target, options, respond);
      // Like node:https, a request only ends early through its own signal.
      const req = new EventEmitter();
      options.signal?.addEventListener("abort", () =>
        req.emit("error", new Error("aborted")),
      );
      return req;
    });
    const result = follow(start, cancel.signal).catch((e: Error) => e);
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    (cause === "cancellation" ? cancel : deadline).abort();
    const error = await result;
    expect(error).toBeInstanceOf(Error);
    expect([(error as Error).name, (error as Error).message]).toContain(
      expected,
    );
    expect(get).toHaveBeenCalledTimes(2);
    expect(redirects[0]?.destroyed).toBe(true);
  });
  it("applies the size limit after a redirect", async () => {
    const { image } = setupRedirects(["/large"]);
    image.headers["content-length"] = String(MAX_BLOB_BYTES + 1);
    await expect(follow(start, signal)).rejects.toThrow("too_large");
  });
});

describe("wildcard hosts", () => {
  const wildcard = createOriginDownloader([" *.HF.co "]);
  it.each([
    "https://cdn.hf.co/x",
    "https://us.aws.cdn.hf.co/x",
  ])("allows %s", async (origin) => {
    setup();
    expect(await wildcard(origin, signal)).toEqual(Buffer.from("fixture"));
  });
  it.each([
    "https://hf.co/x",
    "https://evilhf.co/x",
    "https://cdn.hf.co.evil.test/x",
    "https://cdn.hf.co./x",
    "https://.hf.co/x",
    "https://eu..hf.co/x",
  ])("denies %s", async (origin) => {
    await expect(wildcard(origin, signal)).rejects.toThrow("origin_denied");
    expect(get).not.toHaveBeenCalled();
  });
  it.each([
    "*",
    "*.",
    "*.com",
    "*.com.",
    "*hf.co",
    "*.*.co",
    "cdn.*.co",
    "**.hf.co",
  ])("rejects the entry %s", (host) => {
    expect(() => createOriginDownloader(["hub.test.co", host])).toThrow(
      "Invalid origin host wildcard",
    );
  });
});

it.each([
  true,
  false,
])("enforces the size limit with declared length %s", async (declared) => {
  const { response } = setup(
    undefined,
    declared ? [] : [Buffer.alloc(MAX_BLOB_BYTES), Buffer.alloc(1)],
  );
  if (declared) response.headers["content-length"] = String(MAX_BLOB_BYTES + 1);
  await expect(download(url, signal)).rejects.toThrow("too_large");
  expect(response.destroyed).toBe(true);
});
it("rejects compressed content", async () => {
  const { response } = setup();
  response.headers["content-encoding"] = "gzip";
  await expect(download(url, signal)).rejects.toThrow("origin_denied");
});
it("sanitizes network errors and propagates cancellation", async () => {
  get.mockImplementation(() => {
    throw new Error(url);
  });
  await expect(download(url, signal)).rejects.toThrow(/^fetch_failed$/);
  const controller = new AbortController();
  controller.abort();
  await expect(download(url, controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(get).toHaveBeenCalledTimes(1);
});
it("applies a deadline while reading", async () => {
  setup();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  await expect(download(url, signal)).rejects.toThrow("fetch_timeout");
});
