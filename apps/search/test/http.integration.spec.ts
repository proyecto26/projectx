/**
 * The HTTP API with its real pipes and PostgreSQL, and no Temporal. Works on
 * its own `<database>_search_api_test` database.
 *
 *   POSTGRES_HOST=localhost pnpm --filter @projectx/search test:integration
 */
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { type INestApplication, Module } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";
import { PrismaService, SearchRepositoryService } from "@projectx/db";
import {
  type ProductSearchResponseDto,
  SEARCH_IMAGE_MAX_BYTES,
} from "@projectx/models";
import { load } from "dotenv-mono";
import { Client, Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppModule } from "../src/app/app.module";
import type { HttpConfig, SemanticConfig } from "../src/config";
import { embeddingServer, towards } from "./embeddingServer";
import { declaring, PNG } from "./images";

// No public requests. Only the HTTPS socket is replaced, leaving both origin checks in place.
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("node:https", async (load) => ({
  ...(await load<typeof import("node:https")>()),
  get,
}));

load();
const configuredUrl = process.env.DATABASE_URL;
if (!configuredUrl) throw new Error("DATABASE_URL is not set");
const testUrl = new URL(configuredUrl);
testUrl.pathname = `${testUrl.pathname}_search_api_test`;
const testName = testUrl.pathname.slice(1);
// PostgreSQL cuts longer names, and could drop the configured database
if (!/^[\w-]{1,63}$/.test(testName))
  throw new Error(`${testName} can't name the test database`);

async function start(
  semantic: SemanticConfig | null,
  pageSearch?: HttpConfig["pageSearch"],
) {
  class RootModule {}
  const search = AppModule.forConfig({
    port: 0,
    environment: "production",
    logLevel: "silent",
    cursorSecret: "s".repeat(32),
    semantic,
    pageSearch,
  });
  Module({ imports: [search] })(RootModule);
  const app = await bootstrapApp(RootModule);
  const url = (await app.getUrl()).replace("[::1]", "127.0.0.1");
  return { app, url };
}

let app: INestApplication;
let url: string;
let pool: Pool;

async function post(body: unknown, init: RequestInit = {}) {
  const response = await fetch(`${url}/search/products`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...init,
  });
  return { status: response.status, body: await response.json() };
}

async function search(body: unknown): Promise<ProductSearchResponseDto> {
  const response = await post(body);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

const sessionCount = async () =>
  (await pool.query("SELECT count(*)::int AS n FROM search_session")).rows[0].n;

beforeAll(async () => {
  const admin = new URL(configuredUrl);
  admin.pathname = "/postgres";
  const adminClient = new Client({ connectionString: admin.toString() });
  await adminClient.connect();
  await adminClient.query(`DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`);
  await adminClient.query(`CREATE DATABASE "${testName}"`);
  await adminClient.end();
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: dirname(require.resolve("@projectx/db/package.json")),
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
    stdio: "pipe",
  });
  pool = new Pool({ connectionString: testUrl.toString() });
  await pool.query(
    `WITH owner AS (
       INSERT INTO "user" (email, status, updated_at)
       VALUES ('api@test.dev', 'Active', now()) RETURNING id
     )
     INSERT INTO product (created_by, name, sku, image_url, estimated_price, download_urls, tags, status, category, updated_at)
     SELECT owner.id, 'Ceramic vase ' || n, 'VASE-' || n, 'https://example.com/' || n || '.webp',
       n, '{}', '{}', 'Available', CASE WHEN n <= 25 THEN 'Home' ELSE 'Art' END, now()
     FROM owner, generate_series(1, 30) n`,
  );

  // Without its settings indexing stays off, and text search works
  process.env.DATABASE_URL = testUrl.toString();
  delete process.env.EMBED_IMAGE_URL;
  ({ app, url } = await start(null));
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("GET /health", () => {
  it("is up with only the database and reports indexing apart", async () => {
    const response = await fetch(`${url}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "up",
      database: "up",
      indexing: {
        status: "not_configured",
        reason: "Missing EMBED_IMAGE_URL",
      },
    });
  });
});

describe("POST /search/products", () => {
  it("pages filtered results with fresh product rows", async () => {
    const first = await search({
      q: "  vase ",
      categories: ["Home"],
      minPrice: 3,
      maxPrice: 22,
      limit: 12,
    });
    expect(first).toMatchObject({
      mode: "lexical",
      degraded: false,
      partial: false,
      totalEstimate: 20,
      totalIsCapped: false,
      removedSinceSearch: 0,
      timings: { embedMs: null, queryMs: expect.any(Number) },
    });
    expect(first.products).toHaveLength(12);
    expect(first.products[0]).toMatchObject({
      name: "Ceramic vase 3",
      estimatedPrice: 3,
    });
    expect(first.scores[0]).toEqual({
      productId: first.products[0]?.id,
      score: 1 / 61,
      similarity: null,
      lexicalScore: expect.any(Number),
      lexicalSource: "fts",
      vectorRank: null,
      lexicalRank: 1,
    });

    // A new match doesn't enter the ranking; edits and removals show up
    await pool.query(
      "UPDATE product SET estimated_price = 99 WHERE sku = 'VASE-15'",
    );
    await pool.query(
      "UPDATE product SET status = 'Unavailable' WHERE sku = 'VASE-16'",
    );
    const second = await search({ cursor: first.cursor, limit: 12 });
    expect(second).toMatchObject({
      cursor: null,
      totalEstimate: 20,
      removedSinceSearch: 1,
    });
    expect(second.products.map((p) => p.sku)).toEqual(
      [15, 17, 18, 19, 20, 21, 22].map((n) => `VASE-${n}`),
    );
    expect(second.products[0]?.estimatedPrice).toBe(99);
  });

  it("finds typos through trigrams and answers an empty page for no match", async () => {
    const typo = await search({ q: "cermic vsae" });
    expect(typo.scores[0]?.lexicalSource).toBe("trigram");
    expect(await search({ q: "!!!" })).toMatchObject({
      products: [],
      scores: [],
      cursor: null,
      totalEstimate: 0,
    });
  });

  it("answers while the tables of the indexer are locked", async () => {
    const lock = await pool.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(
        "LOCK TABLE asset, product_asset IN ACCESS EXCLUSIVE MODE",
      );
      expect((await search({ q: "vase" })).products).toHaveLength(12);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });

  it("suggests without writing a session", async () => {
    const before = await sessionCount();
    const response = await search({ q: "vase", suggest: true, limit: 4 });
    expect(response.products).toHaveLength(4);
    expect(response.cursor).toBeNull();
    expect(await sessionCount()).toBe(before);
  });

  it("answers 410 once the session expired", async () => {
    const { cursor } = await search({ q: "vase", limit: 1 });
    await pool.query(
      "UPDATE search_session SET expires_at = (now() AT TIME ZONE 'UTC') - interval '1 second'",
    );
    expect(await post({ cursor })).toMatchObject({
      status: 410,
      body: { statusCode: 410, code: "SEARCH_EXPIRED" },
    });
  });

  it.each([
    [{}, "INVALID_SEARCH"],
    [{ q: "vase", minPrice: 5, maxPrice: 1 }, "INVALID_SEARCH"],
    [{ q: "vase", suggest: true, limit: 6 }, "INVALID_SEARCH"],
    [{ q: "vase", cursor: "forged" }, "INVALID_SEARCH"],
    [{ cursor: "forged" }, "INVALID_CURSOR"],
    // Rejected by the validation pipe, which has no code
    [{ q: "   " }, undefined],
    [{ q: "\0" }, undefined],
    [{ q: "a".repeat(201) }, undefined],
    [{ q: 42 }, undefined],
    [{ q: "vase", limit: 49 }, undefined],
    [{ q: "vase", limit: "12" }, undefined],
    [{ q: "vase", minPrice: -1 }, undefined],
    [{ q: "vase", categories: "Home" }, undefined],
    [{ q: "vase", imageKey: "query/1" }, undefined],
  ])("answers 400 for %j", async (body, code) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(response.body.code).toBe(code);
  });

  it("answers 503 when the database stops answering, and recovers", async () => {
    const lock = await pool.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("LOCK TABLE product IN ACCESS EXCLUSIVE MODE");
      expect(await post({ q: "vase" })).toMatchObject({
        status: 503,
        body: { statusCode: 503, code: "SEARCH_UNAVAILABLE" },
      });
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    expect((await search({ q: "vase" })).products).toHaveLength(12);
  });

  it("writes no session for a client that went away", async () => {
    await pool.query("DELETE FROM search_session");
    const lock = await pool.connect();
    const gone = new AbortController();
    try {
      await lock.query("BEGIN");
      await lock.query("LOCK TABLE product IN ACCESS EXCLUSIVE MODE");
      const request = post({ q: "vase" }, { signal: gone.signal });
      const rejected = expect(request).rejects.toThrow();
      await expect
        .poll(async () => {
          const { rows } = await pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
            [testName],
          );
          return rows.length;
        })
        .toBeGreaterThan(0);
      gone.abort();
      await rejected;
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    // A later complete search is the only one that stored its ranking
    await search({ q: "vase" });
    expect(await sessionCount()).toBe(1);
  });
});

describe("without semantic search", () => {
  it("has no vector endpoints", async () => {
    for (const path of ["image", "page", "1/similar"]) {
      const response = await fetch(`${url}/search/products/${path}`, {
        method: "POST",
      });
      expect(response.status).toBe(404);
      expect((await response.json()).code).toBeUndefined();
    }
  });
});

describe("semantic search", () => {
  let semantic: Awaited<ReturnType<typeof start>>;
  let embeddings: Awaited<ReturnType<typeof embeddingServer>>;
  let profileId: number;
  let otherProfileId: number;
  const ids: Record<string, number> = {};
  const vectors = (profile = profileId) => ({
    body: { vectors: [towards(1)], vector: towards(1), profileId: profile },
  });
  const skus = ({ products }: ProductSearchResponseDto) =>
    products.map((p) => p.sku);
  /** The cosine of VASE-n is 1 - n / 31, so 18 products are above 0.40 */
  const similarTo = (n: number) => 1 - n / 31;

  async function send(path: string, init: RequestInit) {
    const response = await fetch(`${semantic.url}/search/products${path}`, {
      method: "POST",
      ...init,
    });
    return { status: response.status, body: await response.json() };
  }
  const json = (path: string, body: unknown) =>
    send(path, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  function byImage(image?: Uint8Array | null, options?: unknown) {
    const form = new FormData();
    if (image) form.append("image", new Blob([new Uint8Array(image)]), "a.png");
    if (options !== undefined)
      form.append(
        "options",
        typeof options === "string" ? options : JSON.stringify(options),
      );
    return send("/image", { body: form });
  }

  beforeAll(async () => {
    await pool.query("DELETE FROM search_session");
    await pool.query(
      "UPDATE product SET status = 'Available', estimated_price = substr(sku, 6)::int",
    );
    const { rows } = await pool.query("SELECT id, sku FROM product");
    for (const { id, sku } of rows) ids[sku] = id;

    const prisma = new PrismaService();
    const repository = new SearchRepositoryService(prisma);
    const profile = {
      model: "fake",
      modelRevision: "1",
      dims: 768,
      dtype: "fp32",
      runtime: "fake",
      documentTemplate: "image",
    };
    profileId = await repository.ensureProfile(profile);
    otherProfileId = await repository.ensureProfile({
      ...profile,
      modelRevision: "2",
    });
    // VASE-30 is only embedded in the other profile, as the best match
    for (let n = 1; n <= 30; n++) {
      const admission = await repository.admitAsset({
        source: "test",
        externalId: String(n),
      });
      if (admission.kind !== "admitted") throw new Error(admission.kind);
      const published = await repository.publishObject(admission, {
        sha256: n.toString(16).padStart(64, "0"),
        ext: "webp",
        contentType: "image/webp",
        bytes: 1,
      });
      if (!published.ok) throw new Error(published.reason);
      const { storageKey } = published.value;
      await repository.markStored(admission, storageKey);
      const [profile, vector] =
        n < 30
          ? [profileId, towards(similarTo(n))]
          : [otherProfileId, towards(1)];
      await repository.writeEmbedding(admission, storageKey, profile, vector);
      const attached = await repository.attachThumbnail(
        ids[`VASE-${n}`] as number,
        admission,
        `https://example.com/${n}.webp`,
      );
      if (!attached.ok) throw new Error(attached.reason);
      const id = ids[`VASE-${n}`] as number;
      const [text] = await repository.pendingTexts(profile, id - 1, 1);
      if (!text) throw new Error("Expected a pending text");
      await repository.writeTextEmbedding(text, profile, vector);
    }
    await prisma.$disconnect();

    embeddings = await embeddingServer(() => vectors());
    semantic = await start(
      {
        embedTextUrl: embeddings.url,
        embedImageUrl: embeddings.url,
        profileId,
      },
      { pageHosts: ["shop.example.test"], imageHosts: ["cdn.example.test"] },
    );
  });

  afterAll(async () => {
    await semantic?.app.close();
    embeddings?.close();
  });

  it("ranks text by both branches in one profile", async () => {
    embeddings.answer = () => vectors();
    // Every product matches the words, so all 30 are lexical hits
    const page = await json("", { q: "ceramic vase", limit: 48 });
    expect(page).toMatchObject({
      status: 200,
      body: { mode: "hybrid", degraded: false, totalEstimate: 30 },
    });
    const { scores }: ProductSearchResponseDto = page.body;
    expect(scores[0]).toMatchObject({
      productId: ids["VASE-1"],
      vectorRank: 1,
      lexicalRank: 1,
      score: 2 / 61,
    });
    // The RRF scores are far below 0.40, which only applies to the cosine
    expect(scores.filter((s) => s.similarity !== null)).toHaveLength(18);
    expect(
      scores.find((s) => s.productId === ids["VASE-30"])?.similarity,
    ).toBeNull();
    // Words that match nothing still find products by meaning
    const meaning = await json("", { q: "zzqxv", categories: ["Home"] });
    expect(skus(meaning.body)[0]).toBe("VASE-1");
    expect(meaning.body.scores[0].lexicalRank).toBeNull();
  });

  it.each([
    ["is down", () => ({ status: 503, body: {} })],
    ["never answers", () => null],
    ["runs another profile", () => vectors(otherProfileId)],
  ])("answers text with words when embed-text %s", async (_, answer) => {
    embeddings.answer = answer;
    const first = await json("", { q: "vase", categories: ["Home"] });
    expect(first).toMatchObject({
      status: 200,
      body: { mode: "lexical", degraded: true, totalEstimate: 25 },
    });
    expect(first.body.scores[0].similarity).toBeNull();
    expect(await json("", { cursor: first.body.cursor })).toMatchObject({
      status: 200,
      body: { mode: "lexical", degraded: true },
    });
  });

  it("suggests without an inference", async () => {
    const before = embeddings.calls.length;
    expect(await json("", { q: "vase", suggest: true })).toMatchObject({
      body: { mode: "lexical", degraded: false },
    });
    expect(embeddings.calls).toHaveLength(before);
  });

  it("sends one mixed query and fuses its vector with the words", async () => {
    embeddings.answer = () => vectors();
    const before = embeddings.calls.length;
    const first = await byImage(PNG, {
      q: "  ceramic vase ",
      categories: ["Home"],
      minPrice: 3,
      limit: 5,
    });
    expect(first).toMatchObject({
      status: 200,
      body: { mode: "hybrid", degraded: false, totalEstimate: 23 },
    });
    expect(first.body.scores[0]).toMatchObject({
      productId: ids["VASE-3"],
      vectorRank: 1,
      lexicalRank: 1,
    });
    const second = await json("", { cursor: first.body.cursor, limit: 5 });
    expect(second.body.mode).toBe("hybrid");
    expect(embeddings.calls).toHaveLength(before + 1);
    const call = embeddings.calls[before];
    expect(call?.path).toBe("/embed/image");
    const form = await new Response(new Uint8Array(call?.body ?? []), {
      headers: { "Content-Type": call?.type ?? "" },
    }).formData();
    expect(form.get("text")).toBe("ceramic vase");
    const file = form.get("image") as File;
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PNG);
  });

  it("keeps mixed results lexical after an outage and rejects unreadable photos", async () => {
    embeddings.answer = () => ({ status: 503, body: {} });
    const first = await byImage(PNG, { q: "vase", categories: ["Home"] });
    expect(first).toMatchObject({
      status: 200,
      body: { mode: "lexical", degraded: true, totalEstimate: 25 },
    });
    embeddings.answer = () => vectors();
    expect(await json("", { cursor: first.body.cursor })).toMatchObject({
      status: 200,
      body: { mode: "lexical", degraded: true },
    });
    embeddings.answer = () => ({ status: 422, body: {} });
    expect(await byImage(PNG, { q: "vase" })).toMatchObject({
      status: 422,
      body: { code: "INVALID_IMAGE" },
    });
  });

  it("pages an image search with the filters of text", async () => {
    embeddings.answer = () => vectors();
    const first = await byImage(PNG, {
      categories: ["Home"],
      minPrice: 3,
      limit: 5,
    });
    expect(first).toMatchObject({
      status: 200,
      body: {
        mode: "vector",
        degraded: false,
        // Only VASE-3 through VASE-8 clear the photo floor
        totalEstimate: 6,
        totalIsCapped: false,
        timings: { embedMs: expect.any(Number) },
      },
    });
    const second = await json("", { cursor: first.body.cursor, limit: 5 });
    expect([...skus(first.body), ...skus(second.body)]).toEqual(
      Array.from({ length: 6 }, (_, i) => `VASE-${i + 3}`),
    );
    expect(second.body.cursor).toBeNull();
    const similarities = [...first.body.scores, ...second.body.scores].map(
      (s) => s.similarity,
    );
    expect(Math.min(...similarities)).toBeGreaterThanOrEqual(0.71);
    // Neither the bytes nor their name are in the database
    const { rows } = await pool.query(
      "SELECT s::text AS session FROM search_session s WHERE mode = 'vector'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].session).not.toContain("a.png");
    expect(rows[0].session).not.toContain(PNG.toString("hex"));
  });

  it("ends its lists when it is turned off", async () => {
    embeddings.answer = () => vectors();
    const { body } = await json("", { q: "vase", limit: 1 });
    expect(body.mode).toBe("hybrid");
    // This service shares the database and the secret, without the flag
    expect(await post({ cursor: body.cursor })).toMatchObject({
      status: 410,
      body: { statusCode: 410, code: "SEARCH_EXPIRED" },
    });
  });

  it("rejects what isn't a small enough image, before any inference", async () => {
    const before = embeddings.calls.length;
    const oversized = Buffer.alloc(SEARCH_IMAGE_MAX_BYTES + 1);
    PNG.copy(oversized);
    for (const [image, status, code] of [
      [null, 400, "INVALID_SEARCH"],
      [Buffer.alloc(0), 400, "INVALID_SEARCH"],
      [oversized, 413, "IMAGE_TOO_LARGE"],
      [declaring(8000, 5001), 413, "IMAGE_TOO_LARGE"],
      [declaring(17000, 17000), 413, "IMAGE_TOO_LARGE"],
      [Buffer.from("GIF89a"), 415, "UNSUPPORTED_IMAGE"],
      [PNG.subarray(0, 20), 422, "INVALID_IMAGE"],
    ] as const)
      expect(await byImage(image)).toMatchObject({
        status,
        body: { statusCode: status, code },
      });
    for (const options of [
      "not json",
      "[]",
      { limit: 49 },
      { q: 42 },
      { q: "  " },
      { q: "a".repeat(201) },
      { q: "vase", suggest: true },
      { cursor: "bogus" },
      { categories: "Home" },
    ])
      expect((await byImage(PNG, options)).status).toBe(400);
    expect(await json("/image", {})).toMatchObject({
      status: 400,
      body: { code: "INVALID_SEARCH" },
    });
    expect(embeddings.calls).toHaveLength(before);
  });

  it("answers 503 for an image nobody can embed", async () => {
    for (const answer of [
      () => ({ status: 503, body: {} }),
      () => vectors(otherProfileId),
    ]) {
      embeddings.answer = answer;
      expect(await byImage(PNG)).toMatchObject({
        status: 503,
        body: { statusCode: 503, code: "SEARCH_UNAVAILABLE" },
      });
    }
    embeddings.answer = () => ({ status: 422, body: {} });
    expect(await byImage(PNG)).toMatchObject({
      status: 422,
      body: { code: "INVALID_IMAGE" },
    });
  });

  it("finds similar products without the product or an inference", async () => {
    const before = embeddings.calls.length;
    const product = ids["VASE-5"];
    const all = await json(`/${product}/similar`, { limit: 48 });
    expect(all).toMatchObject({
      status: 200,
      body: { mode: "vector", degraded: false, timings: { embedMs: null } },
    });
    expect(skus(all.body)).not.toContain("VASE-5");
    expect(["VASE-4", "VASE-6"]).toContain(skus(all.body)[0]);
    expect(all.body.scores).toHaveLength(8);
    // Cheaper ones exist, but they aren't close enough
    const few = await json(`/${ids["VASE-29"]}/similar`, { maxPrice: 11 });
    expect(skus(few.body)).toEqual(["VASE-11", "VASE-10"]);
    const cheap = await json(`/${product}/similar`, { maxPrice: 7, limit: 2 });
    expect(cheap.body.totalEstimate).toBe(6);
    const next = await json("", { cursor: cheap.body.cursor });
    expect(skus(next.body)).toHaveLength(4);
    // A body is optional
    expect((await send(`/${product}/similar`, {})).status).toBe(200);
    expect(embeddings.calls).toHaveLength(before);
  });

  it("says why a product has no similar ones", async () => {
    // Only embedded in another profile
    expect(await json(`/${ids["VASE-30"]}/similar`, {})).toMatchObject({
      status: 409,
      body: { statusCode: 409, code: "PRODUCT_NOT_INDEXED" },
    });
    for (const id of [2147483647, 99999999999])
      expect(await json(`/${id}/similar`, {})).toMatchObject({
        status: 404,
        body: { statusCode: 404, code: "PRODUCT_NOT_FOUND" },
      });
    expect((await json("/vase/similar", {})).status).toBe(400);
    expect((await json(`/${ids["VASE-5"]}/similar`, { q: "x" })).status).toBe(
      400,
    );
  });

  describe("POST /search/products/page", () => {
    const url = "https://shop.example.test/item?private-page";
    const selected = "https://cdn.example.test/cover.png?private-image";
    const markup = `<meta property="og:image" content="${selected}">`;

    function reply(body: string | Buffer, location?: string) {
      get.mockImplementationOnce((_url, _options, respond) => {
        respond(
          Object.assign(Readable.from([Buffer.from(body)]), {
            complete: true,
            statusCode: location ? 302 : 200,
            headers: {
              "content-type":
                typeof body === "string" ? "text/html" : "image/png",
              location,
            },
          }),
        );
        return new EventEmitter();
      });
    }

    afterEach(() => get.mockReset());

    it("keeps the route off in a semantic deployment until explicitly enabled", async () => {
      const off = await start({
        embedTextUrl: embeddings.url,
        embedImageUrl: embeddings.url,
        profileId,
      });
      try {
        const response = await fetch(
          `${off.url}/search/products/page?url=${encodeURIComponent(url)}`,
          {
            method: "POST",
          },
        );
        expect(response.status).toBe(404);
        expect(await response.text()).not.toContain("private-page");
        expect(get).not.toHaveBeenCalled();
      } finally {
        await off.app.close();
      }
    });

    it("returns a generic 400 for invalid bodies without fetching or echoing a URL", async () => {
      const invalid = {
        status: 400,
        body: {
          statusCode: 400,
          code: "INVALID_SEARCH",
          message: "Invalid product page search",
        },
      };
      for (const body of [
        {},
        { url: [url] },
        { url, q: "test" },
        { url, [url]: true },
        { url, limit: 0 },
        { url, categories: "Home" },
        { url: "https://user:pass@shop.example.test/item" },
        { url: "https://shop.example.test:8080/item" },
        { url: "http://shop.example.test/" },
        { url: url + "é".repeat(1024) },
      ])
        expect(await json("/page", body)).toEqual(invalid);
      expect(
        await json("/page", { url, minPrice: 10, maxPrice: 9 }),
      ).toMatchObject({
        status: 400,
        body: { code: "INVALID_SEARCH", message: "minPrice is above maxPrice" },
      });
      expect(
        await send("/page", {
          headers: { "Content-Type": "application/json" },
          body: '{"url":https://shop.example.test/item?private-page}',
        }),
      ).toEqual(invalid);
      expect(
        await json(`/page?url=${encodeURIComponent(url)}`, { url }),
      ).toEqual(invalid);
      expect(get).not.toHaveBeenCalled();
    });

    it("gives the same 422 for denied origins, redirects, missing or unreadable images", async () => {
      const denied = {
        status: 422,
        body: {
          statusCode: 422,
          code: "PAGE_IMAGE_UNAVAILABLE",
          message: "No usable product image",
        },
      };
      const before = embeddings.calls.length;
      expect(await json("/page", { url: selected })).toEqual(denied);
      expect(get).not.toHaveBeenCalled();
      reply("", selected);
      expect(await json("/page", { url })).toEqual(denied);
      reply("<html></html>");
      expect(await json("/page", { url })).toEqual(denied);
      reply(markup);
      reply("", url);
      expect(await json("/page", { url })).toEqual(denied);
      expect(get).toHaveBeenCalledTimes(4);
      expect(embeddings.calls).toHaveLength(before);
      reply(markup);
      reply(PNG);
      embeddings.answer = () => ({ status: 422, body: { error: selected } });
      expect(await json("/page", { url })).toEqual(denied);
    });

    it("does not degrade to text or expose the origin on inference failure", async () => {
      embeddings.answer = () => ({ status: 503, body: { error: url } });
      reply(markup);
      reply(PNG);
      const result = await json("/page", { url });
      expect(result).toMatchObject({
        status: 503,
        body: { code: "SEARCH_UNAVAILABLE" },
      });
      expect(JSON.stringify(result)).not.toContain("private-");
    });

    it.each([
      { name: "strong match", n: 1, suggestions: false, count: 1 },
      { name: "close alternative", n: 7, suggestions: true, count: 1 },
      { name: "no match", n: 10, suggestions: false, count: 0 },
    ])("gives photos and links the same $name result", async ({
      n,
      suggestions,
      count,
    }) => {
      embeddings.answer = () => vectors();
      const filters = { minPrice: n, maxPrice: n };
      const upload = await byImage(PNG, filters);
      reply(markup);
      reply(PNG);
      const link = await json("/page", { url, ...filters });
      for (const { status, body } of [upload, link]) {
        expect(status).toBe(200);
        expect(body).toMatchObject({
          mode: "vector",
          degraded: false,
          totalEstimate: count,
          cursor: null,
        });
        expect(skus(body)).toEqual(count ? [`VASE-${n}`] : []);
        expect(!!body.suggestionsOnly).toBe(suggestions);
      }
    });

    it("ranks only the approved image, applies filters and pages without another download", async () => {
      const before = embeddings.calls.length;
      embeddings.answer = () => vectors();
      reply(markup);
      reply(PNG);
      const first = await json("/page", {
        url,
        categories: ["Home"],
        minPrice: 3,
        maxPrice: 7,
        limit: 2,
      });
      expect(first).toMatchObject({
        status: 200,
        body: {
          mode: "vector",
          degraded: false,
          totalEstimate: 5,
          cursor: expect.any(String),
        },
      });
      const second = await json("", { cursor: first.body.cursor });
      expect([...skus(first.body), ...skus(second.body)]).toEqual([
        "VASE-3",
        "VASE-4",
        "VASE-5",
        "VASE-6",
        "VASE-7",
      ]);
      expect(get).toHaveBeenCalledTimes(2);
      expect(embeddings.calls).toHaveLength(before + 1);
      const call = embeddings.calls.at(-1);
      expect(call?.path).toBe("/embed/image");
      expect(call?.body.includes(PNG)).toBe(true);
      expect(call?.body.toString()).not.toContain("private-");
      const { rows } = await pool.query(
        "SELECT s::text AS session FROM search_session s WHERE mode = 'vector'",
      );
      expect(JSON.stringify([first, second, rows])).not.toContain("private-");
    });
  });
});

describe("shutdown", () => {
  it("answers the requests in flight before it disconnects the database", async () => {
    const lock = await pool.connect();
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE product IN ACCESS EXCLUSIVE MODE");
    const pending = post({ q: "vase" });
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
              [testName],
            )
          ).rows.length,
      )
      .toBeGreaterThan(0);
    const closed = app.close();
    await lock.query("ROLLBACK");
    lock.release();
    expect((await pending).status).toBe(200);
    await closed;
    await expect(fetch(`${url}/health`)).rejects.toThrow();
  });
});
