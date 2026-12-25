/**
 * The HTTP API with its real pipes and PostgreSQL, and no Temporal. Works on
 * its own `<database>_search_api_test` database.
 *
 *   POSTGRES_HOST=localhost pnpm --filter @projectx/search test:integration
 */
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { type INestApplication, Module } from "@nestjs/common";
import { bootstrapApp } from "@projectx/core";
import type { ProductSearchResponseDto } from "@projectx/models";
import { load } from "dotenv-mono";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app/app.module";

load();
const configuredUrl = process.env.DATABASE_URL;
if (!configuredUrl) throw new Error("DATABASE_URL is not set");
const testUrl = new URL(configuredUrl);
testUrl.pathname = `${testUrl.pathname}_search_api_test`;
const testName = testUrl.pathname.slice(1);
// PostgreSQL cuts longer names, and could drop the configured database
if (Buffer.byteLength(testName) > 63)
  throw new Error(`${testName} is too long for a database name`);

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
  admin.search = "";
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
  delete process.env.SEARCH_PROFILE_ID;
  class RootModule {}
  const search = AppModule.forConfig({
    port: 0,
    environment: "production",
    logLevel: "silent",
    cursorSecret: "s".repeat(32),
  });
  Module({ imports: [search] })(RootModule);
  app = await bootstrapApp(RootModule);
  url = (await app.getUrl()).replace("[::1]", "127.0.0.1");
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
        reason: "Missing SEARCH_PROFILE_ID",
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
