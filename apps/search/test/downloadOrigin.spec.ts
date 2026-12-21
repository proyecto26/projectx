import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { MAX_BLOB_BYTES } from "@projectx/embeddings/ingestion";
import { afterEach, expect, it, vi } from "vitest";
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
it("closes a redirect without a second request", async () => {
  const { response } = setup();
  response.statusCode = 302;
  response.headers.location = url;
  await expect(download(url, signal)).rejects.toThrow("fetch_failed");
  expect(response.destroyed).toBe(true);
  expect(get).toHaveBeenCalledTimes(1);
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
