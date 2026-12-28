import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { SEARCH_IMAGE_MAX_BYTES } from "@projectx/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { measureProductPages } from "../quality/measure-product-pages.mjs";
import {
  createProductPageImageReader,
  MAX_PAGE_BYTES,
} from "../src/app/products/product-page-image";
import { declaring, PNG } from "./images";

const { get, lookup } = vi.hoisted(() => ({ get: vi.fn(), lookup: vi.fn() }));
vi.mock("node:https", async (load) => ({
  ...(await load<typeof import("node:https")>()),
  get,
}));
vi.mock("node:dns", async (load) => ({
  ...(await load<typeof import("node:dns")>()),
  lookup,
}));

const url = "https://shop.example.test/item?secret=value";
const hosts = {
  pageHosts: ["shop.example.test"],
  imageHosts: ["shop.example.test", "cdn.example.test"],
};
const read = createProductPageImageReader(hosts);
const signal = new AbortController().signal;
const og = '<meta property="og:image" content="/main.png">';
const tweet = '<meta name="twitter:image" content="/tweet.png">';
const tags =
  '<img src="/wide.png" width="1000" height="20"><img width="300" height="200" src="large.png">';

function reply(content: string | Buffer[], type = "text/html") {
  const response = Object.assign(
    Readable.from(
      typeof content === "string" ? [Buffer.from(content)] : content,
    ),
    {
      complete: true,
      statusCode: 200,
      headers: { "content-type": type } as Record<string, string>,
    },
  );
  get.mockImplementationOnce(
    (target: URL, options: RequestOptions, respond) => {
      const request = new EventEmitter();
      queueMicrotask(() =>
        options.lookup?.(target.hostname, { family: 4 }, (err) =>
          err ? request.emit("error", err) : respond(response),
        ),
      );
      return request;
    },
  );
  return response;
}

function redirect(location: string) {
  const response = reply("discard");
  response.statusCode = 302;
  response.headers.location = location;
  return response;
}

beforeEach(() => {
  lookup.mockImplementation((_host, _options, done) =>
    done(null, [{ address: "93.184.216.34", family: 4 }]),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  get.mockReset();
  lookup.mockReset();
});

it("selects the Product image, follows both chains under one deadline and returns the original bytes", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  redirect("/products/boots");
  reply(
    `${tags}${tweet}${og}
    <script type="application/ld+json">
      {"@graph":[{"@type":"Organization","image":"/logo.png"},
        {"@type":["Thing","Product"],"image":[{"contentUrl":"//cdn.example.test/boot.png"}]}]}
    </script>`,
    "Text/HTML; charset=UTF-8",
  );
  redirect("/other.png");
  reply([PNG], "image/png");
  expect(await read(url, signal)).toEqual({
    buffer: PNG,
    contentType: "image/png",
    source: "json-ld",
    selectedUrl: "https://cdn.example.test/boot.png",
  });
  expect(timeout).toHaveBeenCalledTimes(1);
  expect(get.mock.calls.map(([target]) => target.pathname)).toEqual([
    "/item",
    "/products/boots",
    "/boot.png",
    "/other.png",
  ]);
  expect(
    new Set(get.mock.calls.map(([, options]) => options.signal)).size,
  ).toBe(1);
});

it.each([
  [
    '<script type="application/ld+json">[{"mainEntity":{"@type":"https://schema.org/Product","image":"p.png"}}]</script>',
    "products/p.png",
  ],
  [
    `<script type="application/ld+json">{invalid}</script>${tweet}${og}`,
    "main.png",
  ],
  [`${tags}${tweet}`, "tweet.png"],
  ['<img src="photo.png">', "products/photo.png"],
  [
    '<img src="/logo.png" alt="Shop"><img src="/main.png" alt="Sun &amp; Snow"><h1>Sun <em>&amp;</em>  Snow</h1><img src="/other.png" alt="Also bought">',
    "main.png",
  ],
  [`<script>const tag = '${og}'</script>${tags}`, "products/large.png"],
  [
    '<base href="/media/"><meta property="og:image" content="p.png?a=1&amp;b=2#x">',
    "media/p.png?a=1&b=2",
  ],
])("resolves the strongest available signal in %s", async (markup, expected) => {
  redirect("/products/boots");
  reply(markup);
  reply([PNG], "image/png");
  const result = await read(url, signal);
  expect(result.selectedUrl).toBe(`https://shop.example.test/${expected}`);
});

it.each([
  "https://127.0.0.1",
  "https://cdn.example.test",
  "http://shop.example.test",
  "https://user:secret@shop.example.test",
])("denies unapproved page %s", async (target) => {
  await expect(read(target, signal)).rejects.toThrow(/^origin_denied$/);
  expect(get).not.toHaveBeenCalled();
});

it.each([
  "page",
  "image",
])("rechecks a redirected %s with mixed private DNS answers", async (stage) => {
  if (stage === "image") reply(og);
  redirect("/other");
  const blocked = reply(og);
  lookup.mockImplementation((_host, _options, done) =>
    done(
      null,
      get.mock.calls.length === (stage === "image" ? 3 : 2)
        ? [
            { address: "93.184.216.34", family: 4 },
            { address: "10.0.0.1", family: 4 },
          ]
        : [{ address: "93.184.216.34", family: 4 }],
    ),
  );
  await expect(read(url, signal)).rejects.toThrow(/^origin_denied$/);
  expect(blocked.readableDidRead).toBe(false);
});

it.each([
  "https://localhost",
  "https://unapproved.test/x",
  "http://cdn.example.test/",
  "data:image/png;base64,AAAA",
])("never fetches a disallowed image from %s", async (href) => {
  reply(`<meta property="og:image" content="${href}">${tweet}`);
  await expect(read(url, signal)).rejects.toThrow(/^origin_denied$/);
  expect(get).toHaveBeenCalledTimes(1);
});

it.each([
  ["HTML", MAX_PAGE_BYTES],
  ["image", SEARCH_IMAGE_MAX_BYTES],
] as const)("checks declared and streamed %s size", async (kind, limit) => {
  for (const declared of [true, false]) {
    if (kind === "image") reply(og);
    const response = reply(
      declared ? [] : [Buffer.alloc(limit), Buffer.alloc(1)],
      kind === "image" ? "image/png" : "text/html",
    );
    if (declared) response.headers["content-length"] = String(limit + 1);
    await expect(read(url, signal)).rejects.toThrow(/^too_large$/);
    expect(response.destroyed).toBe(true);
  }
});

it("does not retry blocked or non-HTML pages and ignores unrelated images", async () => {
  reply(og).statusCode = 403;
  await expect(read(url, signal)).rejects.toThrow(/^fetch_failed$/);
  reply(og, "application/json");
  await expect(read(url, signal)).rejects.toThrow(/^origin_denied$/);
  reply([PNG]);
  await expect(read(url, signal)).rejects.toThrow(/^origin_denied$/);
  reply(
    '<script type="application/ld+json">{"@type":"Person","image":"private"}</script>',
  );
  await expect(read(url, signal)).rejects.toThrow(/^fetch_failed$/);
  expect(get).toHaveBeenCalledTimes(4);
});

it.each([
  ["image/jpeg", PNG, "origin_denied"],
  ["image/svg+xml", PNG, "origin_denied"],
  ["image/png", Buffer.from("<html>"), "unsupported_image"],
  ["image/png", declaring(20000, 20000), "too_large"],
] as const)("checks declared and sniffed image types and dimensions for %s", async (type, bytes, error) => {
  reply(og);
  reply([bytes], type);
  await expect(read(url, signal)).rejects.toThrow(error);
});

it("stops at cancellation and never starts image retrieval after timeout", async () => {
  const cancelled = new AbortController();
  reply(og).once("data", () => cancelled.abort());
  await expect(read(url, cancelled.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  reply(og).once("data", () => timeout.abort());
  await expect(read(url, signal)).rejects.toThrow(/^fetch_timeout$/);
  expect(get).toHaveBeenCalledTimes(2);
});

it.each([
  '<img src="/logo.png"><img src="/product.png">',
  '<h1>Camera</h1><img src="/side.png" alt="Camera"><img src="/front.png" alt="Camera">',
  '<h1>Camera</h1><h1>Lens</h1><img src="/c.png" alt="Camera"><img src="/l.png" alt="Lens">',
])("rejects ambiguous pages without declared sizes in %s", async (markup) => {
  reply(markup);
  await expect(read(url, signal)).rejects.toThrow(/^fetch_failed$/);
  expect(get).toHaveBeenCalledTimes(1);
});

it("counts a blocked page and wrong choice in the denominator without disclosing addresses", async () => {
  const cases = [1, 2, 3].map((n) => ({
    url: url + n,
    imageUrl: "https://shop.example.test/main.png",
  }));
  reply(og);
  reply([PNG], "image/png");
  reply(tweet);
  reply([PNG], "image/png");
  reply(og).statusCode = 403;
  const result = await measureProductPages(
    JSON.stringify(cases),
    hosts,
    read,
    signal,
  );
  expect(result).toMatchObject({
    total: 3,
    matches: 1,
    fraction: 1 / 3,
    outcomes: ["match", "mismatch", "failed"],
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|example/);
  await expect(
    measureProductPages(
      JSON.stringify([
        ...cases,
        { url: "https://unknown.test/p", imageUrl: cases[0]?.imageUrl },
      ]),
      hosts,
      read,
      signal,
    ),
  ).rejects.toThrow("Invalid benchmark URL");
  expect(get).toHaveBeenCalledTimes(5);
});
