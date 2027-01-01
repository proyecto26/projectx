/**
 * Visual search storage: fencing, locking, garbage collection and queries
 * (docs/ai/search/VISUAL_SEARCH.md). Interleavings use a second connection
 * that holds a lock while the repository call waits on it.
 *
 * Needs a running Postgres with pgvector (docker compose up db). Works on its
 * own `<database>_search_test` database.
 *
 *   POSTGRES_HOST=localhost pnpm --filter @projectx/db test:integration
 *
 * SEARCH_BENCH=1 adds the product search benchmark at 100k assets.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { load } from "dotenv-mono";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../generated/prisma/client";
import {
  createDatabaseAdapter,
  type PrismaService,
} from "../src/lib/prisma.service";
import { ProductRepositoryService } from "../src/lib/product/product-repository.service";
import {
  clampInt,
  EMBEDDING_DIMS,
  type Fence,
  MAX_SCAN_TUPLES,
  SearchRepositoryService,
  sqlState,
} from "../src/lib/search/search-repository.service";
import { SearchSessionService } from "../src/lib/search/search-session.service";
import { ThumbnailReconciliationService } from "../src/lib/search/thumbnail-reconciliation.service";
import { exactProducts } from "./rrf-oracle";

load();
const root = join(__dirname, "..");
const configuredUrl = process.env.DATABASE_URL;
if (!configuredUrl) throw new Error("DATABASE_URL is not set");
const testUrl = new URL(configuredUrl);
const configuredName = testUrl.pathname.slice(1);
testUrl.pathname = `/${configuredName}_search_test`;
const testName = testUrl.pathname.slice(1);
if (!testName.endsWith("_test") || testName === configuredName) {
  throw new Error(`Refusing to run on ${testName}`);
}

let pool: Pool;
let client: PrismaClient;
let repo: SearchRepositoryService;
let profileId: number;
let ownerId: number;

async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await pool.query(text, params)).rows as T[];
}

/** A second connection, for holding locks */
async function connect() {
  const other = new Client({ connectionString: testUrl.toString() });
  await other.connect();
  return other;
}

/** Resolves once another backend is waiting on a lock */
async function waitForLockWait(count = 1) {
  for (let i = 0; i < 200; i++) {
    const [row] = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = $1 AND wait_event_type = 'Lock'`,
      [testName],
    );
    if (row.n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("No backend started waiting on a lock");
}

/** Deterministic unit vector pointing mostly along `axis` */
function vector(axis: number, noise = 0, seed = 1): number[] {
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648 - 0.5;
  };
  const values = Array.from({ length: EMBEDDING_DIMS }, () => random() * noise);
  values[axis % EMBEDDING_DIMS] += 1;
  const norm = Math.hypot(...values);
  return values.map((value) => value / norm);
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let externalCounter = 0;
async function admit(
  extra: {
    source?: string;
    admissionKey?: string;
    externalId?: string;
    originUrl?: string;
  } = {},
) {
  const admission = await repo.admitAsset({
    source: extra.source ?? "test",
    externalId: extra.externalId ?? `asset-${++externalCounter}`,
    admissionKey: extra.admissionKey,
    originUrl: extra.originUrl ?? "https://example.com/image.webp",
    license: "CC0-1.0",
  });
  if (admission.kind !== "admitted") throw new Error("Expected an admission");
  return { assetId: admission.assetId, generation: admission.generation };
}

/** An asset taken through publish, stored and embedded */
async function embeddedAsset(
  embedding: number[],
  content = `bytes-${externalCounter + 1}`,
  colors: string[] = [],
) {
  const fence = await admit();
  const published = await repo.publishObject(fence, {
    sha256: sha(content),
    ext: "webp",
    contentType: "image/webp",
    bytes: 100,
    colors,
  });
  if (!published.ok) throw new Error(published.reason);
  const { storageKey } = published.value;
  expect((await repo.markStored(fence, storageKey)).ok).toBe(true);
  expect(
    (await repo.writeEmbedding(fence, storageKey, profileId, embedding)).ok,
  ).toBe(true);
  return { fence, storageKey };
}

/** An asset with its bytes published and stored, not embedded yet */
async function storedAsset(content: string) {
  const fence = await admit();
  const published = await repo.publishObject(fence, {
    sha256: sha(content),
    ext: "webp",
    contentType: "image/webp",
    bytes: 1,
  });
  if (!published.ok) throw new Error(published.reason);
  expect((await repo.markStored(fence, published.value.storageKey)).ok).toBe(
    true,
  );
  return { fence, storageKey: published.value.storageKey };
}

let productCounter = 0;
async function product(
  name: string,
  extra: { imageUrl?: string; category?: string; status?: string } = {},
) {
  const [row] = await sql<{ id: number }>(
    `INSERT INTO product (created_by, name, sku, image_url, estimated_price, download_urls, tags, status, category, updated_at)
     VALUES ($1, $2, $3, $4, 10, '{}', '{}', $5, $6, now()) RETURNING id`,
    [
      ownerId,
      name,
      `SKU-${++productCounter}`,
      extra.imageUrl ?? `https://example.com/p${productCounter}.webp`,
      extra.status ?? "Available",
      extra.category ?? "Tools",
    ],
  );
  return row.id;
}

const imageUrlOf = async (productId: number) =>
  (
    await sql<{ image_url: string }>(
      "SELECT image_url FROM product WHERE id = $1",
      [productId],
    )
  )[0].image_url;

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
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
    stdio: "pipe",
  });

  pool = new Pool({ connectionString: testUrl.toString(), max: 10 });
  client = new PrismaClient({
    adapter: createDatabaseAdapter(testUrl.toString()),
  });
  repo = new SearchRepositoryService(client as unknown as PrismaService);

  const [owner] = await sql<{ id: number }>(
    `INSERT INTO "user" (email, status, updated_at) VALUES ('search@test.dev', 'Active', now()) RETURNING id`,
  );
  ownerId = owner.id;
  profileId = await repo.ensureProfile({
    model: "google/embeddinggemma-2",
    modelRevision: "test",
    dims: EMBEDDING_DIMS,
    dtype: "q4",
    runtime: "test",
    documentTemplate: "image",
    queryPrompt: "SearchQuery",
  });
}, 120_000);

afterAll(async () => {
  await client?.$disconnect();
  await pool?.end();
});

describe("schema", () => {
  it("creates the search indexes", async () => {
    const rows = await sql<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE indexname = ANY($1) ORDER BY 1",
      [
        [
          "ix_asset_embedding_hnsw",
          "ix_product_search_document",
          "ix_product_search_text_trgm",
          "uq_product_asset_thumbnail",
        ],
      ],
    );
    expect(rows).toHaveLength(4);
  });

  it("normalizes accents and maintains weights across product edits", async () => {
    const id = await product("Cámara");
    const matches = (term: string) =>
      sql(
        "SELECT id FROM product WHERE id = $1 AND search_document @@ to_tsquery('product_search', $2)",
        [id, term],
      );
    expect(await matches("camara:A")).toHaveLength(1);
    await sql(
      "UPDATE product SET name = 'Cafe', description = 'Cámara' WHERE id = $1",
      [id],
    );
    await sql("UPDATE product SET search_document = NULL WHERE id = $1", [id]);
    expect(await matches("café:A & camara:B")).toHaveLength(1);
    expect(await matches("camara:A")).toHaveLength(0);
  });

  it("keeps product.search_text in sync with name and description", async () => {
    const id = await product("Cordless drill");
    await sql(
      "UPDATE product SET description = 'Two batteries' WHERE id = $1",
      [id],
    );
    await sql("UPDATE product SET search_text = 'tampered' WHERE id = $1", [
      id,
    ]);
    const [row] = await sql<{ search_text: string }>(
      "SELECT search_text FROM product WHERE id = $1",
      [id],
    );
    expect(row.search_text).toBe("Cordless drill Two batteries");
  });

  it("keeps q4 and fp32 vectors in separate profiles", async () => {
    const fp32 = await repo.ensureProfile({
      model: "google/embeddinggemma-2",
      modelRevision: "test",
      dims: EMBEDDING_DIMS,
      dtype: "fp32",
      runtime: "test",
      documentTemplate: "image",
      queryPrompt: "SearchQuery",
    });
    expect(fp32).not.toBe(profileId);
  });

  it("refuses to change a profile's settings in place", async () => {
    await expect(
      repo.ensureProfile({
        model: "google/embeddinggemma-2",
        modelRevision: "test",
        dims: EMBEDDING_DIMS,
        dtype: "q4",
        runtime: "test",
        documentTemplate: "image",
        queryPrompt: "Other",
      }),
    ).rejects.toThrow(/other settings/);
  });

  it("has a single profile per model revision", async () => {
    const again = await repo.ensureProfile({
      model: "google/embeddinggemma-2",
      modelRevision: "test",
      dims: EMBEDDING_DIMS,
      dtype: "q4",
      runtime: "test",
      documentTemplate: "image",
      queryPrompt: "SearchQuery",
    });
    expect(again).toBe(profileId);
  });
});

describe("admission", () => {
  it("reuses the generation when the same content is admitted again", async () => {
    const first = await repo.admitAsset({
      source: "test",
      externalId: "retry",
      admissionKey: "etag-1",
    });
    const retry = await repo.admitAsset({
      source: "test",
      externalId: "retry",
      admissionKey: "etag-1",
    });
    expect(retry).toEqual({ ...first, reused: true });
  });

  it("coalesces concurrent admissions of the same content", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        repo.admitAsset({
          source: "test",
          externalId: "concurrent",
          admissionKey: "etag-1",
        }),
      ),
    );
    const generations = new Set(
      results.map((r) => (r.kind === "admitted" ? r.generation : -1)),
    );
    expect(generations).toEqual(new Set([1]));
  });

  it("starts a new generation for new content and stops serving the old vector", async () => {
    const { fence } = await embeddedAsset(vector(1));
    const [{ external_id }] = await sql<{ external_id: string }>(
      "SELECT external_id FROM asset WHERE id = $1",
      [fence.assetId],
    );
    const next = await repo.admitAsset({
      source: "test",
      externalId: external_id,
      admissionKey: "new-content",
    });
    expect(next).toMatchObject({ kind: "admitted", generation: 2 });
    const embeddings = await sql(
      "SELECT 1 FROM asset_embedding WHERE asset_id = $1",
      [fence.assetId],
    );
    expect(embeddings).toHaveLength(0);
  });

  it("never admits a deleted asset again, until it is restored", async () => {
    const fence = await admit();
    expect((await repo.deleteAsset(fence)).ok).toBe(true);
    const [{ external_id }] = await sql<{ external_id: string }>(
      "SELECT external_id FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(
      await repo.admitAsset({ source: "test", externalId: external_id }),
    ).toEqual({ kind: "suppressed", assetId: fence.assetId });

    const restored = await repo.restoreAsset(fence.assetId);
    expect(restored).toEqual({
      ok: true,
      value: { assetId: fence.assetId, generation: fence.generation + 2 },
    });
  });

  it("can't restore an upload: its bytes are gone", async () => {
    const admission = await repo.admitAsset({
      source: "upload",
      externalId: `upload-${++externalCounter}`,
      stagingKey: "staging/upload",
    });
    if (admission.kind !== "admitted") throw new Error("Expected an admission");
    const fence = {
      assetId: admission.assetId,
      generation: admission.generation,
    };
    expect((await repo.deleteAsset(fence)).ok).toBe(true);
    expect(await repo.restoreAsset(fence.assetId)).toEqual({
      ok: false,
      reason: "no_source",
    });
  });
});

describe("ingestion source", () => {
  const stagingKey = "staging/95bd7c47-fb2f-4eb0-941e-5232b21d32d7";
  const originUrl = "https://example.com/recover.webp";
  it("clears the staging reference on deletion and restores from the origin", async () => {
    const admission = await repo.admitAsset({
      source: "test",
      externalId: "staged-restore",
      originUrl,
      stagingKey,
    });
    if (admission.kind !== "admitted") throw new Error(admission.kind);
    const { assetId, generation } = admission;
    expect((await repo.deleteAsset({ assetId, generation })).ok).toBe(true);
    expect(await repo.ingestionSource({ assetId, generation })).toEqual({
      ok: false,
      reason: "deleted",
    });
    expect(
      await repo.recordStaging({ assetId, generation }, stagingKey),
    ).toEqual({ ok: false, reason: "deleted" });
    expect(
      await sql("SELECT staging_key FROM asset WHERE id=$1", [assetId]),
    ).toEqual([{ staging_key: null }]);
    // Tombstones created before this change could still point at staged bytes.
    await sql("UPDATE asset SET staging_key=$1 WHERE id=$2", [
      stagingKey,
      assetId,
    ]);
    const restored = await repo.restoreAsset(assetId);
    if (!restored.ok) throw new Error(restored.reason);
    expect(await repo.ingestionSource(restored.value)).toEqual({
      ok: true,
      value: { kind: "download", originUrl },
    });
    expect(
      await repo.recordStaging({ assetId, generation }, stagingKey),
    ).toEqual({ ok: false, reason: "stale" });
  });

  const otherKey = "staging/3669cc4f-9f2b-414d-88e3-df241d8d17c2";
  it("recovers an expired download without clearing a newer staging key or spending another attempt", async () => {
    const fence = await admit({ originUrl });
    const dispatch = "expired/download/1";
    await repo.beginAttempt([fence], dispatch, 1200);
    await repo.recordStaging(fence, stagingKey);
    const budget = () =>
      sql("SELECT attempts, next_attempt_at FROM asset WHERE id=$1", [
        fence.assetId,
      ]);
    const before = await budget();
    expect(await repo.expireStaging(fence, stagingKey, dispatch)).toEqual({
      ok: true,
      value: "download",
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "download", originUrl },
    });
    await repo.recordStaging(fence, otherKey);
    expect(await repo.expireStaging(fence, stagingKey, dispatch)).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "staged", stagingKey: otherKey },
    });
    expect(await budget()).toEqual(before);
    await repo.deleteAsset(fence);
    expect(await repo.expireStaging(fence, otherKey, dispatch)).toEqual({
      ok: false,
      reason: "deleted",
    });
  });

  it("keeps publication failures scoped to the staging key and dispatch", async () => {
    const fence = await admit({ originUrl });
    const id = "publication/retry";
    await repo.recordStaging(fence, stagingKey);
    await repo.beginAttempt([fence], id, 900);
    const failure = {
      code: "fetch_timeout",
      message: "fetch_timeout",
      retryable: true,
    } as const;
    expect(await repo.markFailed(fence, null, failure, id, otherKey)).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect(
      await repo.markFailed(fence, null, failure, id, stagingKey),
    ).toMatchObject({ ok: true, value: { nextAttemptAt: expect.any(Date) } });
    expect(await repo.ingestionSource(fence, id)).toEqual({
      ok: true,
      value: { kind: "failed" },
    });
    expect(await repo.ingestionSource(fence, "next")).toEqual({
      ok: true,
      value: { kind: "staged", stagingKey },
    });
    await sql(
      "UPDATE asset SET next_attempt_at=now()-interval '1 minute' WHERE id=$1",
      [fence.assetId],
    );
    expect(
      (await repo.repairPage(profileId, fence.assetId - 1)).items,
    ).toContainEqual(fence);
    expect(
      (await repo.beginAttempt([fence], "next", 900, { profileId })).included,
    ).toEqual([fence]);
    await repo.markFailed(
      fence,
      null,
      { code: "decode_failed", message: "decode_failed", retryable: false },
      "next",
      stagingKey,
    );
    expect(
      await sql(
        "SELECT staging_key,error_code,next_attempt_at FROM asset WHERE id=$1",
        [fence.assetId],
      ),
    ).toEqual([
      { staging_key: null, error_code: "decode_failed", next_attempt_at: null },
    ]);
  });

  it("rejects late reservation and copy completion after staging rotates within one generation", async () => {
    const fence = await admit({ originUrl });
    const object = {
      sha256: sha("old"),
      ext: "png",
      contentType: "image/png",
      bytes: 125,
    };
    await repo.recordStaging(fence, stagingKey);
    const changed = { ok: false, reason: "content_changed" };
    expect(await repo.publishObject(fence, object)).toEqual(changed);
    const reserved = await repo.publishObject(fence, object, stagingKey);
    if (!reserved.ok) throw new Error(reserved.reason);
    const destination = reserved.value.storageKey;
    await repo.expireStaging(fence, stagingKey, "late-copy");
    await repo.recordStaging(fence, otherKey);
    expect(await repo.markStored(fence, destination)).toEqual(changed);
    expect(await repo.markStored(fence, destination, stagingKey)).toEqual(
      changed,
    );
    expect(await repo.publishObject(fence, object, stagingKey)).toEqual(
      changed,
    );
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "staged", stagingKey: otherKey },
    });
    const replacement = { ...object, sha256: sha("new") };
    const next = await repo.publishObject(fence, replacement, otherKey);
    if (!next.ok) throw new Error(next.reason);
    expect(next.value.generation).toBe(fence.generation + 1);
    // Recover a lost reservation response only for the same staging object.
    expect(await repo.publishObject(fence, replacement, otherKey)).toEqual(
      next,
    );
    expect(await repo.publishObject(fence, replacement, stagingKey)).toEqual({
      ok: false,
      reason: "stale",
    });
    const current = { ...fence, generation: next.value.generation };
    expect(
      await repo.markStored(current, next.value.storageKey, otherKey),
    ).toEqual({ ok: true, value: null });
    expect(
      await repo.markStored(current, next.value.storageKey, otherKey),
    ).toEqual({ ok: true, value: null });
  });

  it("marks a missing upload terminal and records the failed dispatch", async () => {
    const upload = await repo.admitAsset({
      source: "upload",
      externalId: "expired-upload",
      stagingKey,
    });
    if (upload.kind !== "admitted") throw new Error(upload.kind);
    const { assetId, generation } = upload;
    const fence = { assetId, generation };
    const dispatch = "expired/upload/1";
    await repo.beginAttempt([fence], dispatch, 900);
    expect(await repo.expireStaging(fence, stagingKey, dispatch)).toEqual({
      ok: true,
      value: "expired",
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: false,
      reason: "terminal",
    });
    expect(await repo.expireStaging(fence, stagingKey, dispatch)).toEqual({
      ok: false,
      reason: "terminal",
    });
    expect(
      await sql(
        `SELECT a.error_code, a.next_attempt_at, a.staging_key, a.attempts, d.failed_at IS NOT NULL AS recorded
      FROM asset a JOIN asset_dispatch d ON a.id=d.asset_id WHERE a.id=$1 AND d.dispatch_id=$2`,
        [assetId, dispatch],
      ),
    ).toEqual([
      {
        error_code: "staging_expired",
        next_attempt_at: null,
        staging_key: null,
        attempts: 1,
        recorded: true,
      },
    ]);
  });

  it("keeps one key across concurrent downloads, lost replies and publication retries", async () => {
    const fence = await admit({ originUrl });
    await repo.beginAttempt([fence], "source/run/1", 600);
    const before = await sql(
      "SELECT attempts,next_attempt_at FROM asset WHERE id=$1",
      [fence.assetId],
    );
    const results = await Promise.all(
      [stagingKey, otherKey].map((key) => repo.recordStaging(fence, key)),
    );
    const winner = results[0];
    if (!winner.ok) throw new Error(winner.reason);
    expect([stagingKey, otherKey]).toContain(winner.value);
    expect(results[1]).toEqual(winner);
    expect(await repo.recordStaging(fence, otherKey)).toEqual(winner);
    expect(
      await sql("SELECT attempts,next_attempt_at FROM asset WHERE id=$1", [
        fence.assetId,
      ]),
    ).toEqual(before);
    const staged = {
      ok: true,
      value: { kind: "staged", stagingKey: winner.value },
    };
    expect(await repo.ingestionSource(fence)).toEqual(staged);
    const publication = await repo.publishObject(
      fence,
      {
        sha256: sha("source"),
        ext: "png",
        contentType: "image/png",
        bytes: 125,
      },
      winner.value,
    );
    if (!publication.ok) throw new Error(publication.reason);
    expect(await repo.ingestionSource(fence)).toEqual(staged);
    const { storageKey } = publication.value;
    await repo.markStored(fence, storageKey, winner.value);
    expect(
      await repo.expireStaging(fence, winner.value, "source/run/1"),
    ).toEqual({ ok: false, reason: "stale" });
    expect(await repo.recordStaging(fence, otherKey)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "stored" },
    });
    await repo.writeEmbedding(fence, storageKey, profileId, vector(7));
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "embedded" },
    });
  });

  it("preserves uploaded bytes across retryable failures and rejects terminal work", async () => {
    const upload = await repo.admitAsset({
      source: "upload",
      externalId: "staged-source",
      stagingKey,
    });
    if (upload.kind !== "admitted") throw new Error(upload.kind);
    const fence = { assetId: upload.assetId, generation: upload.generation };
    const failure = {
      code: "storage_unavailable",
      message: "retry",
      retryable: true,
    } as const;
    await repo.markFailed(fence, null, failure);
    expect(await repo.recordStaging(fence, otherKey)).toEqual({
      ok: true,
      value: stagingKey,
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: true,
      value: { kind: "staged", stagingKey },
    });
    await repo.markFailed(fence, null, {
      code: "decode_failed",
      message: "bad image",
      retryable: false,
    });
    expect(await repo.recordStaging(fence, otherKey)).toEqual({
      ok: false,
      reason: "terminal",
    });
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: false,
      reason: "terminal",
    });
  });

  it("does not reuse a previous generation's published object as the new source", async () => {
    const { fence } = await storedAsset("previous");
    const [{ external_id }] = await sql<{ external_id: string }>(
      "SELECT external_id FROM asset WHERE id=$1",
      [fence.assetId],
    );
    const next = await repo.admitAsset({
      source: "test",
      externalId: external_id,
      admissionKey: "another",
      originUrl,
    });
    if (next.kind !== "admitted") throw new Error(next.kind);
    expect(await repo.ingestionSource(fence)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await repo.ingestionSource(next)).toEqual({
      ok: true,
      value: { kind: "download", originUrl },
    });
    await expect(repo.recordStaging(next, "assets/public.png")).rejects.toThrow(
      "Invalid staging key",
    );
    const none = await repo.admitAsset({
      source: "test",
      externalId: "no-source",
    });
    if (none.kind !== "admitted") throw new Error(none.kind);
    expect(await repo.ingestionSource(none)).toEqual({
      ok: false,
      reason: "no_source",
    });
    expect(await repo.recordStaging(none, stagingKey)).toEqual({
      ok: false,
      reason: "no_source",
    });
  });
});

describe("objects", () => {
  const input = (content: string) => ({
    sha256: sha(content),
    ext: "webp",
    contentType: "image/webp",
    bytes: 10,
    width: 64,
    height: 48,
    colors: ["red"],
  });

  it("gives each asset its own key, named by asset, generation and hash", async () => {
    const a = await admit({ source: "source-a" });
    const b = await admit({ source: "source-b" });
    const first = await repo.publishObject(a, input("shared"));
    const second = await repo.publishObject(b, input("shared"));
    if (!first.ok || !second.ok) throw new Error("publish failed");
    expect(first.value.storageKey).toBe(
      `assets/${a.assetId}-${a.generation}-${sha("shared")}.webp`,
    );
    expect(second.value.storageKey).not.toBe(first.value.storageKey);
    const [row] = await sql<{
      sha256: string;
      storage_key: string;
      width: number;
      colors: string[];
    }>("SELECT sha256, storage_key, width, colors FROM asset WHERE id = $1", [
      a.assetId,
    ]);
    expect(row).toEqual({
      sha256: sha("shared"),
      storage_key: first.value.storageKey,
      width: 64,
      colors: ["red"],
    });
    const again = await repo.publishObject(a, input("shared"));
    expect(again).toEqual({
      ok: true,
      value: {
        storageKey: first.value.storageKey,
        generation: a.generation,
        changed: false,
      },
    });
  });

  it("new content gets a new key in a new generation, and the old key is never used again", async () => {
    const fence = await admit();
    const old = await repo.publishObject(fence, input("v1"));
    const next = await repo.publishObject(fence, input("v2"));
    if (!old.ok || !next.ok) throw new Error("publish failed");
    expect(next.value.generation).toBe(fence.generation + 1);
    expect(next.value.storageKey).not.toBe(old.value.storageKey);
    const [asset] = await sql<{ content_revision: number }>(
      "SELECT content_revision FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(asset.content_revision).toBe(1);
    // Back to the first bytes: still a fresh key
    const back = await repo.publishObject(
      { assetId: fence.assetId, generation: next.value.generation },
      input("v1"),
    );
    if (!back.ok) throw new Error(back.reason);
    expect(back.value.storageKey).not.toBe(old.value.storageKey);
    expect(await repo.unreferencedObjects([old.value.storageKey])).toEqual([
      old.value.storageKey,
    ]);
  });

  it("an admission keeps the current content, and publishing the same bytes keeps its key", async () => {
    const fence = await admit({ externalId: "kept-content" });
    const first = await repo.publishObject(fence, input("kept"));
    if (!first.ok) throw new Error(first.reason);
    const readmitted = await repo.admitAsset({
      source: "test",
      externalId: "kept-content",
      admissionKey: "second-admission",
    });
    if (readmitted.kind !== "admitted") throw new Error(readmitted.kind);
    const next = { assetId: fence.assetId, generation: readmitted.generation };
    const same = await repo.publishObject(next, input("kept"));
    expect(same).toEqual({
      ok: true,
      value: {
        storageKey: first.value.storageKey,
        generation: readmitted.generation,
        changed: false,
      },
    });
    expect((await repo.markStored(next, first.value.storageKey)).ok).toBe(true);
  });

  it("the orphan sweep only sees keys no asset holds, in any status", async () => {
    const reserved = await admit();
    const published = await repo.publishObject(reserved, input("reserved"));
    if (!published.ok) throw new Error(published.reason);
    // Admitted, not stored yet: the key is reserved
    expect(
      await repo.unreferencedObjects([published.value.storageKey]),
    ).toEqual([]);
    const failed = await storedAsset("failed-keeps-key");
    await repo.markFailed(failed.fence, failed.storageKey, {
      code: "decode_failed",
      message: "bad",
      retryable: false,
    });
    const deleted = await embeddedAsset(vector(2), "deleted-bytes");
    expect((await repo.deleteAsset(deleted.fence)).ok).toBe(true);
    const unknown = "assets/999999-1-unknown.webp";
    expect(
      await repo.unreferencedObjects([
        published.value.storageKey,
        failed.storageKey,
        deleted.storageKey,
        unknown,
      ]),
    ).toEqual([deleted.storageKey, unknown].sort());
    expect(await repo.unreferencedObjects([])).toEqual([]);
  });

  it("deleting an asset drops its content, and a restore publishes a new key", async () => {
    const fence = await admit({
      externalId: "restore-key",
      originUrl: "https://example.com/restore-key.webp",
    });
    const published = await repo.publishObject(fence, input("restore-bytes"));
    if (!published.ok) throw new Error(published.reason);
    const deleted = await repo.deleteAsset(fence);
    if (!deleted.ok) throw new Error(deleted.reason);
    const [row] = await sql<{
      sha256: string | null;
      storage_key: string | null;
    }>("SELECT sha256, storage_key FROM asset WHERE id = $1", [fence.assetId]);
    expect(row).toEqual({ sha256: null, storage_key: null });
    const restored = await repo.restoreAsset(fence.assetId);
    if (!restored.ok) throw new Error(restored.reason);
    const again = await repo.publishObject(
      restored.value,
      input("restore-bytes"),
    );
    if (!again.ok) throw new Error(again.reason);
    expect(again.value.storageKey).not.toBe(published.value.storageKey);
    expect(again.value.changed).toBe(true);
  });
});

describe("fencing", () => {
  it("replacing the bytes starts a new generation and stops serving the old vector", async () => {
    const { fence, storageKey } = await embeddedAsset(
      vector(12),
      "first-bytes",
    );
    const replaced = await repo.publishObject(fence, {
      sha256: sha("second-bytes"),
      ext: "webp",
      contentType: "image/webp",
      bytes: 1,
    });
    if (!replaced.ok) throw new Error(replaced.reason);
    expect(replaced.value.generation).toBe(fence.generation + 1);
    const [row] = await sql<{ status: string }>(
      "SELECT status::text FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(row.status).toBe("admitted");
    const { hits } = await repo.searchAssets(vector(12), {
      profileId,
      limit: 5,
    });
    expect(hits.map((h) => h.assetId)).not.toContain(fence.assetId);

    // Workers (and search sessions) holding the old generation are fenced out
    expect(await repo.markStored(fence, storageKey)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(
      await repo.writeEmbedding(fence, storageKey, profileId, vector(12)),
    ).toEqual({ ok: false, reason: "stale" });
    const next = { ...fence, generation: replaced.value.generation };
    // The new generation still can't store a vector of the old bytes
    expect(await repo.markStored(next, storageKey)).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect((await repo.markStored(next, replaced.value.storageKey)).ok).toBe(
      true,
    );
    expect(
      (
        await repo.writeEmbedding(
          next,
          replaced.value.storageKey,
          profileId,
          vector(13),
        )
      ).ok,
    ).toBe(true);
    const [embedding] = await sql<{
      input_revision: number;
      ingest_generation: number;
    }>(
      "SELECT input_revision, ingest_generation FROM asset_embedding WHERE asset_id = $1",
      [fence.assetId],
    );
    expect(embedding).toEqual({
      input_revision: 1,
      ingest_generation: next.generation,
    });
  });

  it("late completions and failures don't undo an embedded asset", async () => {
    const { fence, storageKey } = await embeddedAsset(vector(15));
    // A repeated store completion (overlapping repair) is a no-op
    expect(await repo.markStored(fence, storageKey)).toEqual({
      ok: true,
      value: null,
    });
    // A failure from an attempt that lost the race changes nothing
    expect(
      await repo.markFailed(fence, storageKey, {
        code: "fetch_timeout",
        message: "timeout",
        retryable: true,
      }),
    ).toEqual({
      ok: false,
      reason: "stale",
    });
    // A failure from before publication changes nothing either
    expect(
      await repo.markFailed(fence, null, {
        code: "fetch_timeout",
        message: "download failed",
        retryable: true,
      }),
    ).toEqual({
      ok: false,
      reason: "stale",
    });
    const { hits } = await repo.searchAssets(vector(15), {
      profileId,
      limit: 5,
    });
    expect(hits.map((h) => h.assetId)).toContain(fence.assetId);
  });

  it("a retried replacement whose result was lost resumes the new generation", async () => {
    const { fence } = await embeddedAsset(vector(16), "before-crash");
    const input = {
      sha256: sha("after-crash"),
      ext: "webp",
      contentType: "image/webp",
      bytes: 1,
    };
    const first = await repo.publishObject(fence, input);
    if (!first.ok) throw new Error(first.reason);
    // The replacement schedules its own repair, in the same transaction
    const [row] = await sql<{ due: boolean }>(
      "SELECT next_attempt_at > now() AS due FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(row.due).toBe(true);
    // The caller crashed before learning the new generation and retries
    expect(await repo.publishObject(fence, input)).toEqual(first);
    // Other bytes, or an older generation, stay fenced out
    expect(
      await repo.publishObject(fence, {
        ...input,
        sha256: sha("something-else"),
      }),
    ).toEqual({ ok: false, reason: "stale" });
    expect(
      await repo.publishObject(
        { ...fence, generation: fence.generation - 1 },
        input,
      ),
    ).toEqual({ ok: false, reason: "stale" });
  });

  it("a delayed pre-publication failure can't cancel the repair of stored bytes", async () => {
    const { fence, storageKey } = await storedAsset("stored-then-failed");
    const embedding = await repo.markFailed(fence, storageKey, {
      code: "fetch_timeout",
      message: "embedding timeout",
      retryable: true,
    });
    if (!embedding.ok) throw new Error(embedding.reason);
    expect(embedding.value.nextAttemptAt).not.toBeNull();
    // A download attempt that started before publication reports late
    expect(
      await repo.markFailed(fence, null, {
        code: "decode_failed",
        message: "invalid download",
        retryable: false,
      }),
    ).toEqual({
      ok: false,
      reason: "stale",
    });
    const [row] = await sql<{ error: string; due: boolean; attempts: number }>(
      "SELECT error, next_attempt_at IS NOT NULL AS due, attempts FROM asset WHERE id = $1",
      [fence.assetId],
    );
    // markFailed records, it doesn't count (beginAttempt counts dispatches)
    expect(row).toEqual({ error: "embedding timeout", due: true, attempts: 0 });
    // The retry embeds the stored bytes as usual
    expect((await repo.markStored(fence, storageKey)).ok).toBe(true);
    expect(
      (await repo.writeEmbedding(fence, storageKey, profileId, vector(18))).ok,
    ).toBe(true);
  });

  it("storing after a terminal pre-publication failure reschedules repair", async () => {
    const fence = await admit();
    const published = await repo.publishObject(fence, {
      sha256: sha("published-then-late-failure"),
      ext: "webp",
      contentType: "image/webp",
      bytes: 1,
    });
    if (!published.ok) throw new Error(published.reason);
    // A download attempt that lost the race reports a terminal failure first
    const failed = await repo.markFailed(fence, null, {
      code: "decode_failed",
      message: "invalid download",
      retryable: false,
    });
    if (!failed.ok) throw new Error(failed.reason);
    expect(failed.value.nextAttemptAt).toBeNull();
    // The winning attempt stores the bytes, then crashes before embedding
    expect((await repo.markStored(fence, published.value.storageKey)).ok).toBe(
      true,
    );
    const [row] = await sql<{ status: string; due: boolean }>(
      "SELECT status::text, next_attempt_at > now() AS due FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(row).toEqual({ status: "stored", due: true });
  });

  describe("every successful publication keeps repair scheduled after a terminal failure", () => {
    const input = (content: string) => ({
      sha256: sha(content),
      ext: "webp",
      contentType: "image/webp",
      bytes: 1,
    });
    const due = async (assetId: number) =>
      (
        await sql<{ due: boolean | null }>(
          "SELECT next_attempt_at > now() AS due FROM asset WHERE id = $1",
          [assetId],
        )
      )[0].due;

    it("first publication", async () => {
      const fence = await admit();
      expect(
        (
          await repo.markFailed(fence, null, {
            code: "decode_failed",
            message: "invalid download",
            retryable: false,
          })
        ).ok,
      ).toBe(true);
      expect(await due(fence.assetId)).toBeNull();
      expect(
        (await repo.publishObject(fence, input("first-after-terminal"))).ok,
      ).toBe(true);
      expect(await due(fence.assetId)).toBe(true);
    });

    it("same-content publication", async () => {
      const fence = await admit();
      const first = await repo.publishObject(
        fence,
        input("same-after-terminal"),
      );
      if (!first.ok) throw new Error(first.reason);
      expect(
        (
          await repo.markFailed(fence, first.value.storageKey, {
            code: "decode_failed",
            message: "decode failed",
            retryable: false,
          })
        ).ok,
      ).toBe(true);
      expect(await due(fence.assetId)).toBeNull();
      expect(
        (await repo.publishObject(fence, input("same-after-terminal"))).ok,
      ).toBe(true);
      expect(await due(fence.assetId)).toBe(true);
    });

    it("resumed replacement", async () => {
      const { fence } = await embeddedAsset(vector(19), "resume-before");
      const replaced = await repo.publishObject(fence, input("resume-after"));
      if (!replaced.ok) throw new Error(replaced.reason);
      const next = { ...fence, generation: replaced.value.generation };
      expect(
        (
          await repo.markFailed(next, replaced.value.storageKey, {
            code: "decode_failed",
            message: "decode failed",
            retryable: false,
          })
        ).ok,
      ).toBe(true);
      expect(await due(fence.assetId)).toBeNull();
      expect((await repo.publishObject(fence, input("resume-after"))).ok).toBe(
        true,
      );
      expect(await due(fence.assetId)).toBe(true);
    });
  });

  it("records a pre-publication failure on a re-admitted asset", async () => {
    const { fence } = await embeddedAsset(vector(17));
    const [{ external_id }] = await sql<{ external_id: string }>(
      "SELECT external_id FROM asset WHERE id = $1",
      [fence.assetId],
    );
    const again = await repo.admitAsset({
      source: "test",
      externalId: external_id,
      admissionKey: "refetch",
    });
    if (again.kind !== "admitted") throw new Error("Expected an admission");
    const failed = await repo.markFailed(
      { assetId: again.assetId, generation: again.generation },
      null,
      { code: "fetch_timeout", message: "download failed", retryable: true },
    );
    expect(failed.ok).toBe(true);
  });

  it("records a failure on the content it was about, with backoff", async () => {
    const fence = await admit();
    await repo.beginAttempt([fence], "wf/run/1", 600);
    const failed = await repo.markFailed(fence, null, {
      code: "fetch_timeout",
      message: "download failed",
      retryable: true,
    });
    if (!failed.ok) throw new Error(failed.reason);
    expect(failed.value.attempts).toBe(1);
    expect(failed.value.nextAttemptAt).not.toBeNull();
  });

  describe("dispatch accounting and failure precedence", () => {
    const retryable = {
      code: "fetch_timeout",
      message: "timed out",
      retryable: true,
    } as const;
    const terminal = {
      code: "decode_failed",
      message: "not an image",
      retryable: false,
    } as const;
    const state = async (assetId: number) =>
      (
        await sql<{
          status: string;
          attempts: number;
          error_code: string | null;
          error: string | null;
          due: boolean;
          dispatches: number;
        }>(
          `SELECT status::text, attempts, error_code, error, next_attempt_at IS NOT NULL AS due,
             (SELECT count(*)::int FROM asset_dispatch d WHERE d.asset_id = a.id) AS dispatches
           FROM asset a WHERE id = $1`,
          [assetId],
        )
      )[0];
    let seq = 0;
    const dispatch = () => `wf-${++seq}/run/1`;
    const externalIdOf = async (assetId: number) =>
      (
        await sql<{ external_id: string }>(
          "SELECT external_id FROM asset WHERE id = $1",
          [assetId],
        )
      )[0].external_id;

    // TIMESTAMP(3) can round now() past the start of the next transaction.
    const dueNow = (items: Fence[]) =>
      sql(
        "UPDATE asset SET next_attempt_at = now() - interval '1 second' WHERE id = ANY($1)",
        [items.map((item) => item.assetId)],
      );

    describe("repair scan", () => {
      const repair = (items: Fence[], id = dispatch()) =>
        repo.beginAttempt(items, id, 600, { profileId });

      it("pages due admissions, stored items and retryable failures without spending attempts", async () => {
        const first = await admit();
        const future = await admit();
        const { fence: stored } = await storedAsset("repair-page");
        const failed = await admit();
        const deleted = await admit();
        const stopped = await admit();
        await repo.markFailed(failed, null, retryable);
        await repo.markFailed(stopped, null, terminal);
        await repo.deleteAsset(deleted);
        await dueNow([first, stored, failed, deleted]);
        const after = first.assetId - 1;
        expect(await repo.repairPage(profileId, after, 2)).toEqual({
          items: [first, stored],
          next: stored.assetId,
        });
        expect(await repo.repairPage(profileId, stored.assetId, 1)).toEqual({
          items: [failed],
          next: null,
        });
        expect(await state(first.assetId)).toMatchObject({
          attempts: 0,
          dispatches: 0,
        });
        expect(await repair([future, deleted, stopped])).toMatchObject({
          included: [],
          excluded: expect.arrayContaining([
            { fence: future, reason: "not_due" },
            { fence: deleted, reason: "deleted" },
            { fence: stopped, reason: "terminal" },
          ]),
        });
      });

      it("releases queued dispatches when Temporal lost them, not failure backoffs", async () => {
        const queued = await admit();
        expect((await repair([queued])).included).toEqual([]);
        await repo.beginAttempt([queued], dispatch(), 8 * 3600);
        const { fence: done } = await embeddedAsset(vector(3));
        const stopped = await admit();
        await repo.markFailed(stopped, null, terminal);
        // The fourth failed download waits 16 minutes for its last attempt
        const failing = await admit();
        for (let i = 0; i < 4; i++)
          await repo.beginAttempt([failing], dispatch(), 900);
        await repo.markFailed(failing, null, retryable);
        const after = queued.assetId - 1;
        expect((await repo.repairPage(profileId, after)).items).toEqual([]);

        expect(await repo.releaseDispatches()).toBeGreaterThanOrEqual(1);
        expect((await repo.repairPage(profileId, after)).items).toEqual([
          queued,
        ]);
        expect((await repair([queued, done, stopped])).included).toEqual([
          queued,
        ]);
        expect(await state(queued.assetId)).toMatchObject({ attempts: 2 });
      });

      it("caps pages at 500 fences and ignores an unknown profile", async () => {
        const [{ start }] = await sql<{ start: number }>(`
          WITH batch AS (
            INSERT INTO asset (source, external_id, next_attempt_at)
            SELECT 'repair-page', i::text, now() - interval '1 second'
            FROM generate_series(1, 501) i RETURNING id
          ) SELECT min(id) AS start FROM batch`);
        const page = await repo.repairPage(profileId, start - 1, 1000);
        expect(page.items).toHaveLength(500);
        expect(page.next).toBe(page.items[499].assetId);
        const last = await repo.repairPage(profileId, page.items[499].assetId);
        expect(last.items).toHaveLength(1);
        expect(last.next).toBeNull();
        expect(await repo.repairPage(-1, start - 1)).toEqual({
          items: [],
          next: null,
        });
        expect(
          (
            await repo.beginAttempt(last.items, dispatch(), 600, {
              profileId: -1,
            })
          ).included,
        ).toEqual([]);
      });

      it("recovers missing and previous-generation vectors and keeps the attempt budget", async () => {
        const { fence, storageKey } = await storedAsset("repair-missing");
        await repo.beginAttempt([fence], dispatch(), 600);
        await repo.writeEmbedding(fence, storageKey, profileId, vector(1));
        const { fence: old } = await embeddedAsset(vector(2));
        const { fence: healthy } = await embeddedAsset(vector(3));
        await sql("DELETE FROM asset_embedding WHERE asset_id = $1", [
          fence.assetId,
        ]);
        await sql(
          "UPDATE asset_embedding SET ingest_generation = ingest_generation - 1 WHERE asset_id = $1",
          [old.assetId],
        );
        const after = fence.assetId - 1;
        const { items } = await repo.repairPage(profileId, after);
        expect(items).toEqual([fence, old]);
        expect((await repair([healthy])).excluded).toEqual([
          { fence: healthy, reason: "embedded" },
        ]);
        const id = dispatch();
        expect((await repair(items, id)).included).toEqual(items);
        expect((await repair(items, id)).included).toEqual(items);
        expect(await state(fence.assetId)).toMatchObject({
          status: "stored",
          attempts: 2,
          dispatches: 2,
          due: true,
        });
        expect(await repo.repairPage(profileId, after)).toEqual({
          items: [],
          next: null,
        });
        expect(
          (await repo.writeEmbedding(fence, storageKey, profileId, vector(1)))
            .ok,
        ).toBe(true);
        expect(await state(fence.assetId)).toMatchObject({
          status: "embedded",
          due: false,
        });
      });

      it("rechecks deferrals and generations, and lets only one repair spend the last attempt", async () => {
        const fence = await admit();
        const replaced = await admit();
        const deferred = await admit();
        for (let i = 0; i < 4; i++)
          await repo.beginAttempt([fence], dispatch(), 600);
        await dueNow([fence, replaced, deferred]);
        const { items } = await repo.repairPage(profileId, fence.assetId - 1);
        await repo.deferRepair([deferred], 3600);
        await admit({
          externalId: await externalIdOf(replaced.assetId),
          admissionKey: "new",
        });
        const results = await Promise.all([repair(items), repair(items)]);
        expect(results.flatMap((r) => r.included)).toEqual([fence]);
        for (const result of results)
          expect(result.excluded).toEqual(
            expect.arrayContaining([
              { fence: deferred, reason: "not_due" },
              { fence: replaced, reason: "stale" },
            ]),
          );
        expect(await state(fence.assetId)).toMatchObject({
          attempts: 5,
          due: true,
        });
        await dueNow([fence]);
        expect((await repair([fence])).excluded).toEqual([
          { fence, reason: "attempts_exhausted" },
        ]);
        expect(await state(fence.assetId)).toMatchObject({
          attempts: 5,
          due: false,
          status: "failed",
        });
      });
    });

    it("two failures of one dispatch count one attempt and keep the last error", async () => {
      const { fence, storageKey } = await storedAsset("fail-fail");
      expect(
        (await repo.beginAttempt([fence], dispatch(), 600)).included,
      ).toEqual([fence]);
      await repo.markFailed(fence, storageKey, retryable);
      await repo.markFailed(fence, storageKey, {
        ...retryable,
        message: "again",
      });
      expect(await state(fence.assetId)).toMatchObject({
        status: "failed",
        attempts: 1,
        error: "again",
        due: true,
      });
    });

    it("success wins over a failure in either order", async () => {
      const first = await storedAsset("fail-then-success");
      await repo.markFailed(first.fence, first.storageKey, terminal);
      expect(
        (
          await repo.writeEmbedding(
            first.fence,
            first.storageKey,
            profileId,
            vector(30),
          )
        ).ok,
      ).toBe(true);
      expect(await state(first.fence.assetId)).toMatchObject({
        status: "embedded",
        error: null,
        error_code: null,
        due: false,
      });

      const second = await storedAsset("success-then-fail");
      expect(
        (
          await repo.writeEmbedding(
            second.fence,
            second.storageKey,
            profileId,
            vector(31),
          )
        ).ok,
      ).toBe(true);
      expect(
        await repo.markFailed(second.fence, second.storageKey, retryable),
      ).toEqual({
        ok: false,
        reason: "stale",
      });
      expect((await state(second.fence.assetId)).status).toBe("embedded");
    });

    it("a terminal failure after storage stays terminal", async () => {
      const content = "terminal-after-storage";
      const { fence, storageKey } = await storedAsset(content);
      await repo.markFailed(fence, storageKey, terminal);
      const before = await state(fence.assetId);
      expect(before).toMatchObject({
        status: "failed",
        error_code: "decode_failed",
        due: false,
      });

      expect(await repo.markFailed(fence, storageKey, retryable)).toEqual({
        ok: false,
        reason: "terminal",
      });
      expect(await repo.markStored(fence, storageKey)).toEqual({
        ok: false,
        reason: "terminal",
      });
      const republished = await repo.publishObject(fence, {
        sha256: sha(content),
        ext: "webp",
        contentType: "image/webp",
        bytes: 1,
      });
      expect(republished.ok).toBe(true);
      expect(await repo.beginAttempt([fence], dispatch(), 600)).toEqual({
        included: [],
        excluded: [{ fence, reason: "terminal" }],
      });
      expect(await repo.deferRepair([fence], 600)).toBe(0);
      expect(await state(fence.assetId)).toEqual(before);
    });

    it("counts one attempt per dispatch, and the sixth dispatch terminalizes", async () => {
      const { fence, storageKey } = await storedAsset("five-dispatches");
      for (let i = 1; i <= 5; i++) {
        expect(
          (await repo.beginAttempt([fence], dispatch(), 600)).included,
        ).toEqual([fence]);
        await repo.markFailed(fence, storageKey, retryable);
        expect(await state(fence.assetId)).toMatchObject({
          attempts: i,
          status: "failed",
          due: true,
        });
      }
      expect(await repo.beginAttempt([fence], dispatch(), 600)).toEqual({
        included: [],
        excluded: [{ fence, reason: "attempts_exhausted" }],
      });
      expect(await state(fence.assetId)).toMatchObject({
        attempts: 5,
        status: "failed",
        error_code: "attempts_exhausted",
        due: false,
      });
    });

    it("five dispatches failing before storage keep a deadline; the sixth terminalizes", async () => {
      const fence = await admit();
      for (let i = 1; i <= 5; i++) {
        await repo.beginAttempt([fence], dispatch(), 600);
        expect((await repo.markFailed(fence, null, retryable)).ok).toBe(true);
      }
      expect(await state(fence.assetId)).toMatchObject({
        attempts: 5,
        status: "failed",
        due: true,
      });
      expect(
        (await repo.beginAttempt([fence], dispatch(), 600)).excluded,
      ).toEqual([{ fence, reason: "attempts_exhausted" }]);
    });

    it("a replayed dispatch is counted once, also with another one in between", async () => {
      const fence = await admit();
      const [a, b] = [dispatch(), dispatch()];
      await repo.beginAttempt([fence], a, 600);
      // A's acknowledgement was lost; a schedule-to-start retry reuses its id too
      expect((await repo.beginAttempt([fence], a, 600)).included).toEqual([
        fence,
      ]);
      await repo.beginAttempt([fence], b, 600);
      expect((await repo.beginAttempt([fence], a, 600)).included).toEqual([
        fence,
      ]);
      expect(await state(fence.assetId)).toMatchObject({
        attempts: 2,
        dispatches: 2,
      });
    });

    it("concurrent dispatches each count once", async () => {
      const fence = await admit();
      const [a, b] = [dispatch(), dispatch()];
      await Promise.all([
        repo.beginAttempt([fence], a, 600),
        repo.beginAttempt([fence], b, 600),
        repo.beginAttempt([fence], a, 600),
      ]);
      expect(await state(fence.assetId)).toMatchObject({
        attempts: 2,
        dispatches: 2,
      });
    });

    it("at the cap, the fifth dispatch stays admitted on replay until a new one terminalizes", async () => {
      const replay = await admit();
      for (let i = 1; i < 5; i++)
        await repo.beginAttempt([replay], dispatch(), 600);
      const fifth = dispatch();
      await repo.beginAttempt([replay], fifth, 600);
      expect(await repo.beginAttempt([replay], fifth, 600)).toEqual({
        included: [replay],
        excluded: [],
      });
      expect(await state(replay.assetId)).toMatchObject({
        attempts: 5,
        due: true,
      });

      // A (fifth), B (new), A again: B finds the budget spent, A is then out
      const newer = dispatch();
      expect((await repo.beginAttempt([replay], newer, 600)).excluded).toEqual([
        { fence: replay, reason: "attempts_exhausted" },
      ]);
      expect((await repo.beginAttempt([replay], fifth, 600)).excluded).toEqual([
        { fence: replay, reason: "terminal" },
      ]);
    });

    it("dispatches only live, pending items of the current generation", async () => {
      const pending = await admit();
      const { fence: embedded } = await embeddedAsset(vector(32));
      const stale = { ...pending, generation: pending.generation - 1 };
      const result = await repo.beginAttempt(
        [pending, embedded, stale, { assetId: -1, generation: 1 }],
        dispatch(),
        600,
      );
      expect(result.included).toEqual([pending]);
      expect(result.excluded.map((e) => e.reason)).toEqual([
        "embedded",
        "stale",
        "missing",
      ]);
    });

    it("deferRepair only moves a deadline later", async () => {
      const fence = await admit();
      await repo.deferRepair([fence], 3600);
      const deadline = async () =>
        (
          await sql<{ at: Date }>(
            "SELECT next_attempt_at AS at FROM asset WHERE id = $1",
            [fence.assetId],
          )
        )[0].at.getTime();
      const later = await deadline();
      await repo.deferRepair([fence], 60);
      expect(await deadline()).toBe(later);
      expect((await state(fence.assetId)).attempts).toBe(0);
    });

    it("exhaustAttempts terminalizes pending items and leaves embedded ones", async () => {
      const pending = await admit();
      const { fence: embedded } = await embeddedAsset(vector(33));
      const id = dispatch();
      await repo.beginAttempt([pending, embedded], id, 600);
      expect(
        await repo.exhaustAttempts([pending, embedded], id, "dispatch_failed"),
      ).toEqual([pending]);
      expect(await state(pending.assetId)).toMatchObject({
        status: "failed",
        error_code: "dispatch_failed",
        due: false,
      });
      expect((await state(embedded.assetId)).status).toBe("embedded");
    });

    it("a profile mismatch stays within reach of repair", async () => {
      const fence = await admit();
      const id = dispatch();
      await repo.beginAttempt([fence], id, 8 * 3600);
      expect(
        await repo.exhaustAttempts([fence], id, "profile_mismatch"),
      ).toEqual([fence]);
      const [row] = await sql<{ status: string; soon: boolean }>(
        `SELECT status::text AS status, next_attempt_at BETWEEN now()
           AND now() + interval '15 minutes' AS soon FROM asset WHERE id = $1`,
        [fence.assetId],
      );
      expect(row).toEqual({ status: "failed", soon: true });
    });

    it("a profile mismatch on the last dispatch can still be repaired", async () => {
      const fence = await admit();
      for (let i = 0; i < 4; i++)
        await repo.beginAttempt([fence], dispatch(), 600);
      const last = dispatch();
      await repo.beginAttempt([fence], last, 600);
      expect((await state(fence.assetId)).attempts).toBe(5);
      await repo.exhaustAttempts([fence], last, "profile_mismatch");
      // A retry after a lost response changes nothing
      expect(
        await repo.exhaustAttempts([fence], last, "profile_mismatch"),
      ).toEqual([]);
      expect((await state(fence.assetId)).attempts).toBe(4);
      await dueNow([fence]);
      expect(
        (await repo.beginAttempt([fence], dispatch(), 600, { profileId }))
          .included,
      ).toEqual([fence]);
    });

    it("only the latest dispatch of a generation can give up on an item", async () => {
      const fence = await admit();
      const a = dispatch();
      const b = dispatch();
      await repo.beginAttempt([fence], a, 600);
      await repo.beginAttempt([fence], b, 600);
      // A gives up while B (newer) still owns the item: nothing changes
      expect(await repo.exhaustAttempts([fence], a, "dispatch_failed")).toEqual(
        [],
      );
      expect(await state(fence.assetId)).toMatchObject({
        status: "admitted",
        due: true,
      });
      // A dispatch never counted for the generation owns nothing either
      expect(
        await repo.exhaustAttempts([fence], dispatch(), "dispatch_failed"),
      ).toEqual([]);
      expect(await repo.exhaustAttempts([fence], b, "dispatch_failed")).toEqual(
        [fence],
      );
      expect(await state(fence.assetId)).toMatchObject({
        status: "failed",
        error_code: "dispatch_failed",
        due: false,
      });
    });

    it("a dispatch from before a content replacement can't give up on the new generation", async () => {
      const { fence, storageKey } = await storedAsset("replaced-under-a");
      const a = dispatch();
      await repo.beginAttempt([fence], a, 600);
      const replaced = await repo.publishObject(fence, {
        sha256: sha("replaced-under-a-2"),
        ext: "webp",
        contentType: "image/webp",
        bytes: 1,
      });
      if (!replaced.ok) throw new Error(replaced.reason);
      expect(storageKey).not.toBe(replaced.value.storageKey);
      const next = { ...fence, generation: replaced.value.generation };
      expect(await repo.exhaustAttempts([next], a, "dispatch_failed")).toEqual(
        [],
      );
      // The workflow re-admits the new generation before its next stage
      expect((await repo.beginAttempt([next], a, 600)).included).toEqual([
        next,
      ]);
      expect((await state(fence.assetId)).attempts).toBe(1);
    });

    it("publication and storage keep a dispatch's longer deferral", async () => {
      const fence = await admit();
      await repo.beginAttempt([fence], dispatch(), 8 * 3600);
      const hoursLeft = async () =>
        (
          await sql<{ hours: number }>(
            "SELECT (extract(epoch FROM next_attempt_at - now()) / 3600)::float8 AS hours FROM asset WHERE id = $1",
            [fence.assetId],
          )
        )[0].hours;
      expect(await hoursLeft()).toBeGreaterThan(7.9);
      const published = await repo.publishObject(fence, {
        sha256: sha("long-deferral"),
        ext: "webp",
        contentType: "image/webp",
        bytes: 1,
      });
      if (!published.ok) throw new Error(published.reason);
      expect(await hoursLeft()).toBeGreaterThan(7.9);
      expect(
        (await repo.markStored(fence, published.value.storageKey)).ok,
      ).toBe(true);
      expect(await hoursLeft()).toBeGreaterThan(7.9);
    });

    it("tells a restart of the dispatch that recorded a failure, not other dispatches", async () => {
      const { fence, storageKey } = await storedAsset("failed-in-dispatch");
      const a = dispatch();
      await repo.beginAttempt([fence], a, 600);
      await repo.markFailed(fence, storageKey, retryable, a);
      const read = async (id: string) => {
        const input = await repo.embeddingInput(fence, profileId, id);
        if (!input.ok) throw new Error(input.reason);
        return input.value.failedInDispatch;
      };
      expect(await read(a)).toBe(true);
      expect(await read(dispatch())).toBe(false);
      // Back to stored by a later dispatch: no longer failed at all
      expect((await repo.markStored(fence, storageKey)).ok).toBe(true);
      expect(await read(a)).toBe(false);
    });

    it("reports a write that found the generation already embedded", async () => {
      const { fence, storageKey } = await storedAsset("duplicate-write");
      expect(
        await repo.writeEmbedding(fence, storageKey, profileId, vector(34)),
      ).toEqual({ ok: true, value: { duplicate: false } });
      expect(
        await repo.writeEmbedding(fence, storageKey, profileId, vector(34)),
      ).toEqual({ ok: true, value: { duplicate: true } });
    });

    it("a same-key admission reuses a failed generation; a terminal one stays terminal", async () => {
      const failed = await admit({ admissionKey: "same-failed" });
      await repo.beginAttempt([failed], dispatch(), 600);
      await repo.markFailed(failed, null, retryable);
      const again = await repo.admitAsset({
        source: "test",
        externalId: await externalIdOf(failed.assetId),
        admissionKey: "same-failed",
      });
      expect(again).toEqual({ kind: "admitted", ...failed, reused: true });
      expect(await state(failed.assetId)).toMatchObject({
        attempts: 1,
        status: "failed",
        due: true,
      });

      const exhausted = await admit({ admissionKey: "same-exhausted" });
      for (let i = 0; i < 6; i++)
        await repo.beginAttempt([exhausted], dispatch(), 600);
      expect(
        await repo.admitAsset({
          source: "test",
          externalId: await externalIdOf(exhausted.assetId),
          admissionKey: "same-exhausted",
        }),
      ).toEqual({
        kind: "terminal",
        ...exhausted,
        errorCode: "attempts_exhausted",
      });
    });

    it("a new generation starts with a fresh budget", async () => {
      const fence = await admit({ admissionKey: "budget-v1" });
      for (let i = 0; i < 6; i++)
        await repo.beginAttempt([fence], dispatch(), 600);
      const next = await repo.admitAsset({
        source: "test",
        externalId: await externalIdOf(fence.assetId),
        admissionKey: "budget-v2",
      });
      if (next.kind !== "admitted") throw new Error(next.kind);
      expect(next.generation).toBe(fence.generation + 1);
      expect(await state(fence.assetId)).toMatchObject({
        status: "admitted",
        attempts: 0,
        error_code: null,
        dispatches: 0,
        due: true,
      });
    });

    it("reads embedding inputs and batch outcomes from the database", async () => {
      const { fence: done, storageKey } = await embeddedAsset(vector(34));
      const stored = await storedAsset("outcome-stored");
      const notReady = await admit();
      const broken = await storedAsset("outcome-broken");
      await repo.markFailed(broken.fence, broken.storageKey, terminal);

      const input = await repo.embeddingInput(done, profileId);
      if (!input.ok) throw new Error(input.reason);
      expect(input.value).toMatchObject({
        storageKey,
        status: "embedded",
        embedded: true,
        retryable: true,
      });
      expect(
        await repo.embeddingInput({ ...done, generation: 0 }, profileId),
      ).toEqual({
        ok: false,
        reason: "stale",
      });

      expect(
        await repo.batchOutcome(
          [done, stored.fence, notReady, broken.fence],
          profileId,
        ),
      ).toEqual([
        { fence: done, outcome: "embedded" },
        { fence: stored.fence, outcome: "skipped", reason: "pending" },
        { fence: notReady, outcome: "skipped", reason: "not_ready" },
        {
          fence: broken.fence,
          outcome: "failed",
          errorCode: "decode_failed",
          retryable: false,
        },
      ]);
    });
  });

  it("rejects work for an older generation", async () => {
    const fence = await admit({ admissionKey: "a" });
    const [{ external_id }] = await sql<{ external_id: string }>(
      "SELECT external_id FROM asset WHERE id = $1",
      [fence.assetId],
    );
    await repo.admitAsset({
      source: "test",
      externalId: external_id,
      admissionKey: "b",
    });
    expect(await repo.markStored(fence, 0)).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await repo.deleteAsset(fence)).toEqual({
      ok: false,
      reason: "stale",
    });
    const [row] = await sql<{ deleted_at: Date | null }>(
      "SELECT deleted_at FROM asset WHERE id = $1",
      [fence.assetId],
    );
    expect(row.deleted_at).toBeNull();
  });

  it("doesn't embed an asset before its bytes are stored", async () => {
    const fence = await admit();
    expect(await repo.writeEmbedding(fence, 0, profileId, vector(3))).toEqual({
      ok: false,
      reason: "not_ready",
    });
  });

  it("never serves an embedding from another generation", async () => {
    const { fence } = await embeddedAsset(vector(4));
    const before = await repo.searchAssets(vector(4), {
      profileId,
      limit: 5,
    });
    expect(before.hits.map((h) => h.assetId)).toContain(fence.assetId);
    await sql(
      "UPDATE asset_embedding SET ingest_generation = ingest_generation - 1 WHERE asset_id = $1",
      [fence.assetId],
    );
    const after = await repo.searchAssets(vector(4), { profileId, limit: 5 });
    expect(after.hits.map((h) => h.assetId)).not.toContain(fence.assetId);
  });
});

describe("interleavings", () => {
  /** Locks the asset row on another connection and runs `hold` there */
  async function holding(fence: Fence, hold: (other: Client) => Promise<void>) {
    const other = await connect();
    await other.query("BEGIN");
    await other.query("SELECT 1 FROM asset WHERE id = $1 FOR UPDATE", [
      fence.assetId,
    ]);
    await hold(other);
    return {
      commit: async () => {
        await other.query("COMMIT");
        await other.end();
      },
    };
  }

  it("repair scan rechecks the vector after a concurrent writer releases the asset lock", async () => {
    const { fence } = await embeddedAsset(vector(42));
    await sql(
      "UPDATE asset_embedding SET ingest_generation = ingest_generation - 1 WHERE asset_id = $1",
      [fence.assetId],
    );
    const { items } = await repo.repairPage(profileId, fence.assetId - 1);
    expect(items).toEqual([fence]);
    const writer = await holding(fence, async (other) => {
      await other.query(
        "UPDATE asset_embedding SET ingest_generation = $2 WHERE asset_id = $1",
        [fence.assetId, fence.generation],
      );
    });
    const result = repo.beginAttempt(items, "waiting-repair", 600, {
      profileId,
    });
    try {
      await waitForLockWait();
    } finally {
      await writer.commit();
    }
    expect(await result).toEqual({
      included: [],
      excluded: [{ fence, reason: "embedded" }],
    });
    expect(
      await sql("SELECT status,attempts FROM asset WHERE id=$1", [
        fence.assetId,
      ]),
    ).toEqual([{ status: "embedded", attempts: 0 }]);
  });

  it("admission wins over an embedding write that was waiting", async () => {
    const { fence, storageKey } = await storedAsset("adm-vs-emb");
    const admission = await holding(fence, (other) =>
      other
        .query(
          "UPDATE asset SET ingest_generation = ingest_generation + 1, status = 'admitted' WHERE id = $1",
          [fence.assetId],
        )
        .then(() => undefined),
    );
    const write = repo.writeEmbedding(fence, storageKey, profileId, vector(5));
    await waitForLockWait();
    await admission.commit();
    expect(await write).toEqual({ ok: false, reason: "stale" });
    expect(
      await sql("SELECT 1 FROM asset_embedding WHERE asset_id = $1", [
        fence.assetId,
      ]),
    ).toHaveLength(0);
  });

  it("deletion wins over an embedding write that was waiting", async () => {
    const { fence, storageKey } = await storedAsset("del-vs-emb");
    const deletion = await holding(fence, (other) =>
      other
        .query(
          "UPDATE asset SET deleted_at = now(), ingest_generation = ingest_generation + 1, storage_key = NULL WHERE id = $1",
          [fence.assetId],
        )
        .then(() => undefined),
    );
    const write = repo.writeEmbedding(fence, storageKey, profileId, vector(6));
    await waitForLockWait();
    await deletion.commit();
    expect(await write).toEqual({ ok: false, reason: "deleted" });
    expect(
      await sql("SELECT 1 FROM asset_embedding WHERE asset_id = $1", [
        fence.assetId,
      ]),
    ).toHaveLength(0);
  });

  it("a deletion waiting behind an embedding write removes the embedding", async () => {
    const { fence } = await storedAsset("emb-vs-del");
    const writer = await holding(fence, async (other) => {
      await other.query(
        `INSERT INTO asset_embedding (asset_id, profile_id, ingest_generation, embedding)
         VALUES ($1, $2, $3, $4::halfvec(768))`,
        [
          fence.assetId,
          profileId,
          fence.generation,
          `[${vector(7).join(",")}]`,
        ],
      );
    });
    const deletion = repo.deleteAsset(fence);
    await waitForLockWait();
    await writer.commit();
    expect((await deletion).ok).toBe(true);
    expect(
      await sql("SELECT 1 FROM asset_embedding WHERE asset_id = $1", [
        fence.assetId,
      ]),
    ).toHaveLength(0);
  });

  it("deletion wins over a thumbnail attachment that was waiting", async () => {
    const { fence } = await embeddedAsset(vector(8));
    const productId = await product("Deleted thumbnail");
    const deletion = await holding(fence, (other) =>
      other
        .query(
          "UPDATE asset SET deleted_at = now(), ingest_generation = ingest_generation + 1, storage_key = NULL WHERE id = $1",
          [fence.assetId],
        )
        .then(() => undefined),
    );
    const attach = repo.attachThumbnail(
      productId,
      fence,
      await imageUrlOf(productId),
    );
    await waitForLockWait();
    await deletion.commit();
    expect(await attach).toEqual({ ok: false, reason: "deleted" });
    expect(
      await sql("SELECT 1 FROM product_asset WHERE product_id = $1", [
        productId,
      ]),
    ).toHaveLength(0);
  });

  it("product deletion and asset deletion don't deadlock", async () => {
    const { fence } = await embeddedAsset(vector(9));
    const productId = await product("Removed product");
    expect(
      (
        await repo.attachThumbnail(
          productId,
          fence,
          await imageUrlOf(productId),
        )
      ).ok,
    ).toBe(true);
    const other = await connect();
    await other.query("BEGIN");
    await other.query("DELETE FROM product WHERE id = $1", [productId]);
    const deletion = repo.deleteAsset(fence);
    await waitForLockWait();
    await other.query("COMMIT");
    await other.end();
    expect((await deletion).ok).toBe(true);
  });

  it("a thumbnail attachment waiting on a deleted product writes nothing", async () => {
    const { fence } = await embeddedAsset(vector(10));
    const productId = await product("Vanishing product");
    const url = await imageUrlOf(productId);
    const other = await connect();
    await other.query("BEGIN");
    await other.query("DELETE FROM product WHERE id = $1", [productId]);
    const attach = repo.attachThumbnail(productId, fence, url);
    await waitForLockWait();
    await other.query("COMMIT");
    await other.end();
    expect(await attach).toEqual({ ok: false, reason: "missing" });
  });

  it("a delayed detach doesn't remove a thumbnail for the product's new image", async () => {
    const { fence } = await embeddedAsset(vector(14));
    const productId = await product("Image comes back");
    await sql("UPDATE product SET image_url = NULL WHERE id = $1", [productId]);
    // The detach for the removed image is queued; the product gets a new one
    await sql(
      "UPDATE product SET image_url = 'https://example.com/back.webp' WHERE id = $1",
      [productId],
    );
    expect(
      (
        await repo.attachThumbnail(
          productId,
          fence,
          "https://example.com/back.webp",
        )
      ).ok,
    ).toBe(true);
    expect(await repo.detachThumbnail(productId)).toEqual({
      ok: false,
      reason: "url_changed",
    });
    expect(
      await sql("SELECT 1 FROM product_asset WHERE product_id = $1", [
        productId,
      ]),
    ).toHaveLength(1);

    await sql("UPDATE product SET image_url = NULL WHERE id = $1", [productId]);
    expect((await repo.detachThumbnail(productId)).ok).toBe(true);
  });

  it("drops a thumbnail ingested from an image the product no longer shows", async () => {
    const { fence } = await embeddedAsset(vector(11));
    const productId = await product("Changed image");
    const oldUrl = await imageUrlOf(productId);
    await sql(
      "UPDATE product SET image_url = 'https://example.com/new.webp' WHERE id = $1",
      [productId],
    );
    expect(await repo.attachThumbnail(productId, fence, oldUrl)).toEqual({
      ok: false,
      reason: "url_changed",
    });
  });

  it("retries after a deadlock", async () => {
    const fence = await admit();
    const url = "https://example.com/deadlock.webp";
    const productId = await product("Deadlock", { imageUrl: url });
    const [{ deadlocks: before }] = await sql<{ deadlocks: string }>(
      "SELECT deadlocks FROM pg_stat_database WHERE datname = $1",
      [testName],
    );

    // The other session takes the locks in the wrong order and detects
    // deadlocks later, so the repository's transaction is the one aborted
    const other = await connect();
    await other.query("SET deadlock_timeout = '10s'");
    await other.query("BEGIN");
    // Asset before product: the reverse of the repository's lock order
    await other.query("SELECT 1 FROM asset WHERE id = $1 FOR UPDATE", [
      fence.assetId,
    ]);
    const attach = repo.attachThumbnail(productId, fence, url);
    await waitForLockWait();
    await other.query("SELECT 1 FROM product WHERE id = $1 FOR UPDATE", [
      productId,
    ]);
    await other.query("COMMIT");
    await other.end();

    expect((await attach).ok).toBe(true);
    const [{ deadlocks: after }] = await sql<{ deadlocks: string }>(
      "SELECT deadlocks FROM pg_stat_database WHERE datname = $1",
      [testName],
    );
    expect(Number(after)).toBeGreaterThan(Number(before));
  });
});

describe("queries", () => {
  const corpus: { assetId: number; colors: string[] }[] = [];

  beforeAll(async () => {
    // 2,000 embedded assets around 40 directions, a quarter of them red
    await sql(
      `INSERT INTO asset (source, external_id, sha256, storage_key, content_type, bytes,
         colors, ingest_generation, status, license)
       SELECT 'fixture', 'fixture-' || g, encode(sha256(('fixture-' || g)::bytea), 'hex'),
         'assets/fixture-' || g || '.webp', 'image/webp', 1,
         CASE WHEN g % 4 = 0 THEN ARRAY['red'] ELSE ARRAY['blue'] END,
         1, 'embedded', 'CC0-1.0'
       FROM generate_series(1, 2000) g`,
    );
    const assets = await sql<{ id: number; colors: string[] }>(
      `SELECT a.id, a.colors FROM asset a
       WHERE a.source = 'fixture' ORDER BY a.id`,
    );
    expect(assets).toHaveLength(2000);
    for (const [index, asset] of assets.entries()) {
      corpus.push({ assetId: asset.id, colors: asset.colors });
      await sql(
        `INSERT INTO asset_embedding (asset_id, profile_id, ingest_generation, embedding)
         VALUES ($1, $2, 1, $3::halfvec(768))`,
        [
          asset.id,
          profileId,
          `[${vector(index % 40, 0.8, index + 1).join(",")}]`,
        ],
      );
    }
    await sql("ANALYZE asset_embedding");
  }, 120_000);

  /** Exact nearest neighbours, with the vector index turned off */
  async function exactNeighbours(query: number[], color: string | null) {
    const other = await connect();
    try {
      await other.query("SET enable_indexscan = off");
      const { rows } = await other.query<{ id: number }>(
        `SELECT a.id FROM asset_embedding e JOIN asset a ON a.id = e.asset_id
         WHERE e.profile_id = $1 AND e.ingest_generation = a.ingest_generation
           AND a.status = 'embedded' AND a.deleted_at IS NULL
           AND ($3::text IS NULL OR $3 = ANY(a.colors))
         ORDER BY e.embedding <=> $2::halfvec(768), a.id LIMIT 10`,
        [profileId, `[${query.join(",")}]`, color],
      );
      return rows.map((row) => row.id);
    } finally {
      await other.end();
    }
  }

  it("uses the HNSW index for asset search", async () => {
    const other = await connect();
    try {
      await other.query("BEGIN");
      await other.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
      const { rows } = await other.query<{ "QUERY PLAN": string }>(
        `EXPLAIN SELECT asset_id FROM asset_embedding
         ORDER BY embedding <=> $1::halfvec(768) LIMIT 10`,
        [`[${vector(0).join(",")}]`],
      );
      expect(rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain(
        "ix_asset_embedding_hnsw",
      );
      await other.query("ROLLBACK");
    } finally {
      await other.end();
    }
  });

  it("the repository's asset search query can use the HNSW index", async () => {
    // On 2,000 rows the planner rightly prefers an exact scan; the benchmark
    // checks that it picks the index unforced at 100k
    const plan = await repo.explainAssetSearch(vector(5, 0.8, 99), {
      profileId,
      limit: 10,
      colors: ["red"],
      preferIndex: true,
    });
    expect(plan).toContain("Index Scan using ix_asset_embedding_hnsw");
    expect(plan).toMatch(/Order By: \(embedding <=>/);
  });

  it("caps the scan settings a caller passes, and still answers", async () => {
    const results = await repo.searchAssets(vector(5, 0.8, 99), {
      profileId,
      limit: 1e9,
      efSearch: Number.NaN,
      maxScanTuples: Number.POSITIVE_INFINITY,
    });
    expect(results.hits.length).toBeLessThanOrEqual(200);
    expect(clampInt(1e12, 1000, MAX_SCAN_TUPLES, 20_000)).toBe(MAX_SCAN_TUPLES);
    expect(clampInt(Number.NaN, 1, 200, 200)).toBe(200);
    expect(clampInt(12.9, 1, 200, 200)).toBe(12);
    expect(clampInt(-5, 1, 200, 200)).toBe(1);
  });

  it("keeps filtered recall@10 at 0.95 or more against exact search", async () => {
    let found = 0;
    let total = 0;
    for (let q = 0; q < 20; q++) {
      const query = vector(q * 2, 0.8, 10_000 + q);
      const color = q % 2 === 0 ? "red" : null;
      const options = {
        profileId,
        limit: 10,
        colors: color ? [color] : undefined,
        // The approximate path, not the exact plan the planner picks at 2,000 rows
        preferIndex: true,
      };
      if (q === 0) {
        expect(await repo.explainAssetSearch(query, options)).toContain(
          "Index Scan using ix_asset_embedding_hnsw",
        );
      }
      const { hits } = await repo.searchAssets(query, options);
      const exact = await exactNeighbours(query, color);
      const returned = new Set(hits.map((h) => h.assetId));
      found += exact.filter((id) => returned.has(id)).length;
      total += exact.length;
      for (const [i, hit] of hits.entries()) {
        if (i > 0)
          expect(hit.similarity).toBeLessThanOrEqual(hits[i - 1].similarity);
        if (color) {
          const entry = corpus.find((c) => c.assetId === hit.assetId);
          expect(entry?.colors).toContain(color);
        }
      }
    }
    expect(found / total).toBeGreaterThanOrEqual(0.95);
  });

  it("applies the minimum similarity", async () => {
    const { hits } = await repo.searchAssets(vector(3, 0.8, 77), {
      profileId,
      limit: 50,
      minSimilarity: 0.5,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.similarity >= 0.5)).toBe(true);
  });

  it("ranks products by their thumbnail, exactly, with filters", async () => {
    const drill = await product("Cordless drill", { category: "Tools" });
    const kettle = await product("Steel kettle", {
      category: "Kitchen & Home",
    });
    const hidden = await product("Discontinued drill", {
      category: "Tools",
      status: "Discontinued",
    });
    const links: [number, number][] = [
      [drill, 100],
      [kettle, 200],
      [hidden, 100],
    ];
    for (const [productId, axis] of links) {
      const { fence } = await embeddedAsset(
        vector(axis),
        `product-${productId}`,
        productId === kettle ? ["red"] : ["blue"],
      );
      const attached = await repo.attachThumbnail(
        productId,
        fence,
        await imageUrlOf(productId),
      );
      expect(attached.ok).toBe(true);
    }

    const hits = await repo.searchProductsByVector(vector(100), {
      profileId,
    });
    expect(hits.map((h) => h.productId)).toEqual([drill, kettle]);
    expect(hits[0].similarity).toBeCloseTo(1, 2);
    expect(hits[0].storageKey).toMatch(/^assets\/\d+-\d+-[0-9a-f]{64}\.webp$/);

    const red = await repo.searchProductsByVector(vector(100), {
      profileId,
      colors: ["red"],
    });
    expect(red.map((h) => h.productId)).toEqual([kettle]);
    const kitchen = await repo.searchProductsByVector(vector(100), {
      profileId,
      categories: ["Kitchen & Home"],
      minSimilarity: 0.9,
    });
    expect(kitchen).toEqual([]);

    // The product now shows another image: its old thumbnail isn't scored
    await sql(
      "UPDATE product SET image_url = 'https://example.com/other.webp' WHERE id = $1",
      [drill],
    );
    const after = await repo.searchProductsByVector(vector(100), {
      profileId,
    });
    expect(after.map((h) => h.productId)).toEqual([kettle]);
  });

  it("ranks by the stored embedding of a product, in its profile", async () => {
    const twin = async (name: string, noise: number) => {
      const id = await product(name, { category: "Twins" });
      const { fence } = await embeddedAsset(vector(400, noise), `twin-${id}`);
      const url = await imageUrlOf(id);
      expect((await repo.attachThumbnail(id, fence, url)).ok).toBe(true);
      return id;
    };
    const first = await twin("Bell", 0);
    const second = await twin("Gong", 0.02);
    const stored = await repo.productEmbeddings(first, profileId);
    if (!stored?.image) throw new Error("Expected an embedding");
    expect(stored.image).toHaveLength(EMBEDDING_DIMS);

    // The exclusion comes before the limit, and halfvec text loses nothing
    const search = {
      categories: ["Twins"],
      vector: { profileId, embedding: stored.image },
    };
    const [itself] = await repo.searchProducts({ ...search, limit: 1 });
    expect(itself.productId).toBe(first);
    expect(itself.similarity).toBeCloseTo(1, 6);
    expect(
      await repo.searchProducts({
        ...search,
        excludeProductId: first,
        limit: 1,
      }),
    ).toMatchObject([{ productId: second, vectorRank: 1 }]);

    const none = { image: null, text: null };
    expect(await repo.productEmbeddings(first, profileId + 1)).toEqual(none);
    const pending = await product("Chime");
    expect(await repo.productEmbeddings(pending, profileId)).toEqual(none);
    await sql("UPDATE product SET image_url = 'changed' WHERE id = $1", [
      first,
    ]);
    expect(await repo.productEmbeddings(first, profileId)).toEqual(none);
    expect(await repo.productEmbeddings(2147483647, profileId)).toBeNull();
  });

  it("ranks by the mean likeness of image and text", async () => {
    const like = async (name: string, image: number, text?: number) => {
      const id = await product(name, { category: "Likes" });
      const { fence } = await embeddedAsset(vector(500, image), `like-${id}`);
      const url = await imageUrlOf(id);
      expect((await repo.attachThumbnail(id, fence, url)).ok).toBe(true);
      const [pending] = await repo.pendingTexts(profileId, id - 1, 1);
      if (text !== undefined)
        await repo.writeTextEmbedding(pending, profileId, vector(600, text));
      return id;
    };
    const ball = await like("Golf ball", 0, 0);
    const cup = await like("Teacup", 0.01, 0.5);
    const paddle = await like("Paddle", 0.05, 0.01);
    // Without a text vector it can't be compared yet
    await like("Unread", 0, undefined);
    const { image, text } =
      (await repo.productEmbeddings(ball, profileId)) ?? {};
    if (!image || !text) throw new Error("Expected both vectors");
    const search = {
      categories: ["Likes"],
      excludeProductId: ball,
      vector: { embedding: image, profileId },
    };
    const byImage = await repo.searchProducts(search);
    expect(byImage[1]).toMatchObject({ productId: cup });
    const both = await repo.searchProducts({
      ...search,
      vector: { ...search.vector, textEmbedding: text },
    });
    expect(both.map(({ productId }) => productId)).toEqual([paddle, cup]);
    const [{ mean }] = await sql<{ mean: number }>(
      `SELECT (2 - (e.embedding <=> $1::halfvec(768)) - (t.embedding <=> $2::halfvec(768))) / 2 AS mean
       FROM product_asset pa JOIN asset_embedding e USING (asset_id)
       JOIN product_text_embedding t ON t.product_id = pa.product_id WHERE pa.product_id = $3`,
      [JSON.stringify(image), JSON.stringify(text), paddle],
    );
    expect(both[0].similarity).toBeCloseTo(mean, 6);
  });

  it("lists the products whose text is new or changed", async () => {
    const id = await product("Tin whistle", { category: "Music" });
    await sql("UPDATE product SET description = $2 WHERE id = $1", [
      id,
      "é".repeat(5000),
    ]);
    const next = async () =>
      (await repo.pendingTexts(profileId, id - 1, 1)).filter(
        ({ productId }) => productId === id,
      );
    const [pending] = await next();
    expect(pending.text).toMatch(/^Tin whistle\. Music\. é+$/);
    expect(pending.text).toHaveLength(500);
    await repo.writeTextEmbedding(pending, profileId, vector(1));
    expect(await next()).toEqual([]);
    expect(await repo.pendingTexts(profileId + 1, id - 1, 1)).toHaveLength(1);

    await sql("UPDATE product SET name = 'Low whistle' WHERE id = $1", [id]);
    const [changed] = await next();
    expect(changed.text).toMatch(/^Low whistle/);
    await repo.writeTextEmbedding(changed, profileId, vector(2));
    // An older text can't replace the current one
    await repo.writeTextEmbedding(pending, profileId, vector(1));
    expect(await next()).toEqual([]);

    await sql("DELETE FROM product WHERE id = $1", [id]);
    await repo.writeTextEmbedding(changed, profileId, vector(2));
    const left = await sql(
      "SELECT 1 FROM product_text_embedding WHERE product_id = $1",
      [id],
    );
    expect(left).toEqual([]);
  });

  it("finds products by text with trigram KNN", async () => {
    await product("Cordless impact driver");
    const hits = await repo.searchProductsByText("cordless driver", {
      limit: 3,
    });
    const [best] = await sql<{ name: string }>(
      "SELECT name FROM product WHERE id = $1",
      [hits[0].productId],
    );
    expect(best.name).toBe("Cordless impact driver");
    for (const [i, hit] of hits.entries()) {
      if (i > 0) expect(hit.trigram).toBeLessThanOrEqual(hits[i - 1].trigram);
    }
  });
});

describe("product fusion", () => {
  const categories = ["Optics"];
  const query = () => ({ profileId, embedding: vector(22) });
  let both: number;
  let words: number;
  let image: number;
  beforeAll(async () => {
    both = await product("Cámara", { category: "Optics" });
    words = await product("Lens", { category: "Optics" });
    image = await product("Tripod", { category: "Optics" });
    await product("Camara", { category: "Optics", status: "Discontinued" });
    await sql(
      "UPDATE product SET description='Camera case for camara' WHERE id=$1",
      [words],
    );
    await sql(
      "UPDATE product SET license='CC0', estimated_price=19.99 WHERE id=$1",
      [both],
    );
    for (const id of [both, image]) {
      const { fence } = await embeddedAsset(
        vector(id === both ? 23 : 22),
        `optic-${id}`,
        ["red"],
      );
      expect(
        (await repo.attachThumbnail(id, fence, await imageUrlOf(id))).ok,
      ).toBe(true);
    }
  });

  it("fuses before the page limit and preserves the breakdown for either branch alone", async () => {
    const options = { categories, vector: query(), text: "camara" };
    const hits = await repo.searchProducts(options);
    expect(hits.map((h) => h.productId)).toEqual([both, image, words]);
    expect(hits[0]).toMatchObject({
      lexicalRank: 1,
      vectorRank: 2,
      lexicalSource: "fts",
    });
    expect(await repo.searchProducts({ ...options, limit: 1 })).toEqual(
      hits.slice(0, 1),
    );
    const threshold = await repo.searchProducts({
      ...options,
      minSimilarity: 0.8,
    });
    expect(threshold.find((h) => h.productId === both)).toMatchObject({
      similarity: null,
      assetId: null,
      lexicalRank: 1,
    });
    for (const input of [
      options,
      { ...options, minSimilarity: 0.8 },
      { categories, vector: query() },
      { categories, text: "cámara" },
      { ...options, colors: ["red"], licenses: ["CC0"] },
      { ...options, text: "camraa" },
      { ...options, minPrice: 19.99 },
      { ...options, maxPrice: 19.98 },
      { ...options, minPrice: 10, maxPrice: 19.99, minSimilarity: 0.8 },
      { ...options, vector: { ...query(), profileId: -1 } },
      { categories, text: "!!!" },
      { categories, text: "zxqv" },
    ]) {
      expect(await repo.searchProducts(input)).toEqual(
        (await exactProducts(pool, input)).expected,
      );
    }
  });

  it("bounds pool acquisition and reuses connections after saturation", async () => {
    // Hold every slot until the pending read fails. Release even on assertion failure.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    const holders = Array.from({ length: 10 }, () =>
      client.$transaction(
        async () => {
          held++;
          await gate;
        },
        { timeout: 10_000 },
      ),
    );
    try {
      await expect.poll(() => held, { timeout: 4_000 }).toBe(10);
      await expect(client.$queryRaw`SELECT 1`).rejects.toThrow(
        /timeout|timed out/i,
      );
    } finally {
      release();
      await Promise.all(holders);
    }
    expect(
      await repo.searchProducts({ categories, text: "camara" }),
    ).toHaveLength(2);
  });

  it("cancels a blocked product query and releases the connection", async () => {
    const other = await connect();
    try {
      await other.query("BEGIN");
      await other.query("LOCK TABLE product IN ACCESS EXCLUSIVE MODE");
      const error = await repo
        .searchProducts({ text: "camara", vector: query() })
        .catch((cause: unknown) => cause);
      expect(sqlState(error)).toBe("57014");
    } finally {
      await other.query("ROLLBACK");
      await other.end();
    }
    expect(
      await repo.searchProducts({ categories, text: "camara" }),
    ).toHaveLength(2);
  });

  it("uses positive trigrams only after filtering out all exact hits", async () => {
    await product("Camraa", { category: "Other" });
    const hits = await repo.searchProducts({ categories, text: "camraa" });
    expect(hits.length).toBeGreaterThan(0);
    expect(
      hits.every(
        (h) => h.lexicalSource === "trigram" && Number(h.lexicalScore) > 0,
      ),
    ).toBe(true);
    expect(hits.some((h) => h.productId === image)).toBe(false);
    expect(await repo.searchProducts({ categories, text: "  " })).toEqual([]);
    expect(await repo.searchProducts({ categories, text: "!!!" })).toEqual([]);
  });

  it("ranks a typo by its closest words and leaves out the noise", async () => {
    const typo = async (name: string, description: string) => {
      const id = await product(name, { category: "Typos" });
      await sql("UPDATE product SET description=$2 WHERE id=$1", [
        id,
        description,
      ]);
      return id;
    };
    const spark = await typo("Spark plug", "Model of a spark plug.");
    await typo("Stapler", "Model of a stapler.");
    const sponge = await typo(
      "Glass sponge (Acanthascus koltuni)",
      "Scan of a deep-sea glass sponge specimen from the invertebrate collection.",
    );
    const input = { categories: ["Typos"], text: "spnoge" };
    // Next to a vector ranking, only close spellings count
    for (const [search, expected] of [
      [input, [sponge, spark]],
      [{ ...input, vector: query() }, [sponge]],
    ] as const) {
      const hits = await repo.searchProducts(search);
      expect(hits.map((hit) => hit.productId)).toEqual(expected);
      expect(hits).toEqual((await exactProducts(pool, search)).expected);
    }
  });

  it("ignores stale thumbnails without hiding eligible lexical matches", async () => {
    const id = await product("Borealis", { category: "Stale" });
    const { fence } = await embeddedAsset(vector(22), "old", ["green"]);
    await repo.attachThumbnail(id, fence, await imageUrlOf(id));
    const input = { categories: ["Stale"], text: "borealis", vector: query() };
    expect(
      await repo.searchProducts({ ...input, colors: ["green"] }),
    ).toHaveLength(1);
    await sql("UPDATE product SET image_url = 'changed' WHERE id=$1", [id]);
    expect(await repo.searchProducts({ ...input, colors: ["green"] })).toEqual(
      [],
    );
    expect(await repo.searchProducts(input)).toMatchObject([
      { productId: id, vectorRank: null, lexicalRank: 1 },
    ]);
  });

  it("applies the price range inside each branch, before its limit", async () => {
    const priced = (price: number, name: string, category: string) =>
      sql<{ id: number }>(
        `INSERT INTO product(created_by,name,sku,estimated_price,download_urls,tags,status,category,updated_at)
         SELECT $1,$2,$3||n,$4::numeric,'{}','{}','Available',$5,now()
         FROM generate_series(1, CASE WHEN $4::numeric = 1 THEN 201 ELSE 1 END) n RETURNING id`,
        [ownerId, name, `PRICE-${category}-${price}-`, price, category],
      );
    // 201 cheaper products rank first (a better match, or a lower id)
    await priced(1, "Gyroscope gyroscope", "Pricing");
    const [{ id }] = await priced(50.5, "Large brass gyroscope", "Pricing");
    for (const text of ["gyroscope", "gyrscope"]) {
      const search = { categories: ["Pricing"], text };
      const all = await repo.searchProducts(search);
      expect(all).toHaveLength(200);
      expect(all.some((hit) => hit.productId === id)).toBe(false);
      for (const range of [
        { minPrice: 50.5, maxPrice: 50.5 },
        { minPrice: 2 },
      ]) {
        const hits = await repo.searchProducts({ ...search, ...range });
        expect(hits.map((hit) => hit.productId)).toEqual([id]);
      }
    }
  });

  it("breaks ties at both 200-row cutoffs and reports the full-catalog difference", async () => {
    const { fence } = await embeddedAsset(vector(22));
    await sql(
      `WITH p AS (
      INSERT INTO product(created_by,name,description,sku,image_url,estimated_price,download_urls,tags,status,category,updated_at)
      SELECT $1, CASE WHEN n>200 THEN 'Monocular' ELSE 'Scope' END, 'Monocular', 'RRF-'||n,'test',1,'{}','{}','Available','Ranking',now()
      FROM generate_series(1,220) n ORDER BY n RETURNING id
    ) INSERT INTO product_asset(product_id,asset_id,role,source_image_url)
      SELECT id,$2,'thumbnail','test' FROM p`,
      [ownerId, fence.assetId],
    );
    for (const text of ["monocular", "monoclar"]) {
      const options = { categories: ["Ranking"], vector: query(), text };
      const { expected, untruncated } = await exactProducts(pool, options);
      const actual = await repo.searchProducts(options);
      expect(actual).toHaveLength(200);
      expect(actual).toEqual(expected);
      const changed = expected.filter(
        (h, i) => h.productId !== untruncated[i].productId,
      ).length;
      console.info(text, "positions changed by candidate cutoff", changed);
      if (text === "monocular") expect(changed).toBeGreaterThan(0);
    }
  });
});

describe("search sessions", () => {
  let sessions: SearchSessionService;
  const session = {
    mode: "lexical" as const,
    profileId: null,
    queryHash: sha("query"),
    partial: false,
  };
  beforeAll(() => {
    sessions = new SearchSessionService(client as unknown as PrismaService);
  });

  it("orders the full filtered set by price, breaking ties by product ID before paging", async () => {
    const category = "Price checks";
    const ids = [];
    for (const price of [40, 10, 10, 30, 5]) {
      const id = await product("Blue lamp", { category });
      await sql("UPDATE product SET estimated_price=$1 WHERE id=$2", [
        price,
        id,
      ]);
      ids.push(id);
    }
    await product("Blue lamp", { category: "Other" });
    await product("Red lamp", { category });
    await product("Blue lamp", { category, status: "Discontinued" });
    const catalog = new ProductRepositoryService(
      client as unknown as PrismaService,
    );
    const ranked = await repo.searchProducts({
      categories: [category],
      text: "blue",
    });
    for (const sort of ["asc", "desc"] as const) {
      const expected = (sort === "asc" ? [4, 1, 2, 3, 0] : [0, 3, 1, 2, 4]).map(
        (i) => ids[i],
      );
      const pages = [];
      for (const page of [1, 2, 3]) {
        const result = await catalog.findProductsFiltered({
          category,
          search: "blue",
          page,
          limit: 2,
          sort,
        });
        expect(result.total).toBe(5);
        pages.push(...result.products.map((p) => p.id));
      }
      expect(pages).toEqual(expected);
      expect(
        (await sessions.byPrice(ranked, sort)).map((hit) => hit.productId),
      ).toEqual(expected);
    }
  });

  it("returns the stored ranking until it expires, in UTC", async () => {
    await product("Sextant", { category: "Sessions" });
    const results = await repo.searchProducts({
      categories: ["Sessions"],
      text: "sextant",
    });
    expect(results).toHaveLength(1);
    const id = await sessions.create({ ...session, results });
    expect(await sessions.find(id)).toEqual({
      ...session,
      results,
    });
    const [ttl] = await sql<{ minutes: number }>(
      `SELECT extract(epoch FROM expires_at - (now() AT TIME ZONE 'UTC'))::float8 / 60 AS minutes
       FROM search_session WHERE id = $1`,
      [id],
    );
    expect(ttl.minutes).toBeGreaterThan(14);
    expect(ttl.minutes).toBeLessThanOrEqual(15);

    // The column rounds to milliseconds, so a plain now() can be in the future
    await sql(
      "UPDATE search_session SET expires_at = now() AT TIME ZONE 'UTC' - interval '1 millisecond' WHERE id = $1",
      [id],
    );
    expect(await sessions.find(id)).toBeNull();
  });

  it("deletes expired sessions in bounded batches, skipping locked ones", async () => {
    await sql("DELETE FROM search_session");
    await sql(
      `INSERT INTO search_session (mode, query_hash, results, expires_at)
       SELECT 'lexical', $1, '[]', (now() AT TIME ZONE 'UTC') - n * interval '1 minute'
       FROM generate_series(1, 150) n`,
      [session.queryHash],
    );
    const other = await connect();
    const count = async () =>
      (
        await sql<{ n: number }>(
          "SELECT count(*)::int AS n FROM search_session",
        )
      )[0].n;
    try {
      await other.query("BEGIN");
      await other.query(
        "SELECT id FROM search_session ORDER BY expires_at LIMIT 1 FOR UPDATE",
      );
      await sessions.create({ ...session, results: [] });
      expect(await count()).toBe(51);
      const last = await sessions.create({ ...session, results: [] });
      expect(await count()).toBe(3);
      expect(await sessions.find(last)).not.toBeNull();
    } finally {
      await other.query("ROLLBACK");
      await other.end();
    }
  });

  it("reads current products in ranking order and drops what changed", async () => {
    const vectorQuery = { profileId, embedding: vector(300) };
    const names = ["kept", "sold", "relinked", "readmitted", "deleted"];
    const ids: Record<string, number> = {};
    const fences: Record<string, Fence> = {};
    for (const [i, name] of names.entries()) {
      const id = await product(`Astrolabe ${name}`, { category: "Paging" });
      const { fence } = await embeddedAsset(
        vector(300, 0.01 * i),
        `page-${id}`,
      );
      expect(
        (await repo.attachThumbnail(id, fence, await imageUrlOf(id))).ok,
      ).toBe(true);
      ids[name] = id;
      fences[name] = fence;
    }
    const options = { categories: ["Paging"], text: "astrolabe" };
    const scored = await repo.searchProducts({
      ...options,
      vector: vectorQuery,
    });
    const lexical = await repo.searchProducts(options);
    const before = await sessions.currentProducts([...scored].reverse());
    expect(before.map(({ product }) => product.id)).toEqual(
      scored.map((hit) => hit.productId).reverse(),
    );

    await sql("UPDATE product SET status = 'Unavailable' WHERE id = $1", [
      ids.sold,
    ]);
    await sql(
      "UPDATE product SET image_url = 'https://e.com/n' WHERE id = $1",
      [ids.relinked],
    );
    const { external_id } = (
      await sql<{ external_id: string }>(
        "SELECT external_id FROM asset WHERE id = $1",
        [fences.readmitted.assetId],
      )
    )[0];
    await admit({ externalId: external_id, admissionKey: "new bytes" });
    expect((await repo.deleteAsset(fences.deleted)).ok).toBe(true);
    await sql("UPDATE product SET estimated_price = 77.5 WHERE id = $1", [
      ids.kept,
    ]);

    const after = await sessions.currentProducts(scored);
    expect(after.map(({ hit }) => hit.productId)).toEqual([ids.kept]);
    expect(after[0].product).toMatchObject({ estimatedPrice: 77.5 });
    expect(after[0].product).not.toHaveProperty("assets");
    // A lexical hit never depended on the thumbnail
    const words = await sessions.currentProducts(lexical);
    expect(words.map(({ hit }) => hit.productId)).toEqual(
      lexical.map((h) => h.productId).filter((id) => id !== ids.sold),
    );
  });
});

describe("thumbnail reconciliation", () => {
  let scans: ThumbnailReconciliationService;
  beforeEach(async () => {
    await sql(
      "DELETE FROM search_state WHERE key='reconcile:thumbnails' OR key LIKE 'thumbnail:%'",
    );
    scans = new ThumbnailReconciliationService(
      client as unknown as PrismaService,
    );
  });

  it("refreshes only a still-linked generation and resumes from verified staging bytes", async () => {
    const id = await product("Same URL refresh");
    const url = await imageUrlOf(id);
    const input = {
      source: "product",
      externalId: url,
      originUrl: url,
      admissionKey: sha(url),
    };
    const fence = await admit(input);
    const image = {
      ext: "png",
      contentType: "image/png",
      bytes: 68,
      sha256: sha("before"),
    };
    const initial = await repo.publishObject(fence, image);
    if (!initial.ok) throw new Error(initial.reason);
    const key = initial.value.storageKey;
    expect((await repo.markStored(fence, key)).ok).toBe(true);
    expect(
      (await repo.writeEmbedding(fence, key, profileId, vector(41))).ok,
    ).toBe(true);
    expect((await repo.attachThumbnail(id, fence, url)).ok).toBe(true);
    expect(await scans.current(id)).toMatchObject({
      ...fence,
      sha256: image.sha256,
    });

    const refresh = { productId: id, sourceImageUrl: url };
    const next = { ...image, sha256: sha("after") };
    const staged = "staging/95bd7c47-fb2f-4eb0-941e-5232b21d32d7";
    const replace = () => repo.publishObject(fence, next, staged, refresh);
    await expect(
      repo.publishObject(fence, next, "assets/private", refresh),
    ).rejects.toThrow("Invalid staging key");
    expect(await repo.publishObject(fence, image, staged, refresh)).toEqual({
      ok: false,
      reason: "content_changed",
    });
    await sql(
      "UPDATE product SET image_url='https://example.com/other.png' WHERE id=$1",
      [id],
    );
    expect(await replace()).toEqual({ ok: false, reason: "url_changed" });
    await sql("UPDATE product SET image_url=$2 WHERE id=$1", [id, url]);
    const other = await admit();
    expect((await repo.attachThumbnail(id, other, url)).ok).toBe(true);
    expect(await replace()).toEqual({ ok: false, reason: "url_changed" });
    expect(await repo.ingestionSource(fence)).toMatchObject({
      value: { kind: "embedded" },
    });
    expect((await repo.attachThumbnail(id, fence, url)).ok).toBe(true);

    const result = await replace();
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.generation).toBe(fence.generation + 1);
    expect(await replace()).toEqual({ ok: false, reason: "stale" });
    const updated = {
      assetId: fence.assetId,
      generation: result.value.generation,
    };
    expect(await repo.ingestionSource(updated)).toEqual({
      ok: true,
      value: { kind: "staged", stagingKey: staged },
    });
    expect((await repo.productEmbeddings(id, profileId))?.image).toBeNull();
    expect(await repo.publishObject(updated, next, staged)).toEqual({
      ok: true,
      value: { ...result.value, changed: false },
    });
    const freshKey = result.value.storageKey;
    expect((await repo.markStored(updated, freshKey, staged)).ok).toBe(true);
    expect(
      (await repo.writeEmbedding(updated, freshKey, profileId, vector(42))).ok,
    ).toBe(true);
    expect((await repo.productEmbeddings(id, profileId))?.image).toBeTruthy();
    expect(await scans.current(id)).toMatchObject({
      ...updated,
      sha256: next.sha256,
    });
    expect(await admit(input)).toEqual(updated);
  });

  async function edited(stamp: string) {
    const id = await product("Thumbnail");
    await sql("UPDATE product SET updated_at=$1::timestamp(3) WHERE id=$2", [
      stamp,
      id,
    ]);
    return id;
  }

  it("pages across ties, keeps the lower bound and defers the upper boundary", async () => {
    const watermark = "2020-01-01T12:00:00.123Z";
    const upper = "2020-01-01T12:01:00.123Z";
    const old = await edited("2020-01-01T11:55:00.122Z");
    const a = await edited("2020-01-01T11:55:00.123Z");
    const b = await edited("2020-01-01T11:55:00.123Z");
    const boundary = await edited(upper);
    const window = { watermark, upper, full: false };
    const first = await scans.page(window, null, 1);
    expect(first.next).toEqual({
      productId: a,
      updatedAt: "2020-01-01T11:55:00.123Z",
    });
    const second = await scans.page(window, first.next, 1);
    expect(second.items.map((i) => i.productId)).toEqual([b]);
    expect(second.next).toBeNull();
    const full = await scans.page({ ...window, full: true });
    expect(full.items.map((i) => i.productId)).toContain(old);
    const next = await scans.page({
      ...window,
      watermark: upper,
      upper: "2020-01-01T12:02:00.123Z",
    });
    expect(next.items.map((i) => i.productId)).toContain(boundary);
  });

  it("survives replay and resumes due retries beyond the overlap without another edit", async () => {
    const id = await edited("2018-01-01T00:00:00Z");
    await edited("2018-01-02T00:00:00Z");
    const window = await scans.openWindow();
    expect(window.watermark).toBeNull();
    const first = await scans.page(window, null, 1);
    expect(first.items[0].productId).toBe(id);
    await scans.finishPage(window, first, [id]);
    await scans.finishPage(window, first, [id]);
    expect((await scans.openWindow()).watermark).toBeNull();
    const key = `thumbnail:${id}`;
    const state = await client.searchState.findUniqueOrThrow({
      where: { key },
    });
    expect(state.value).toMatchObject({ attempts: 1 });
    expect(JSON.stringify(state.value)).not.toContain("https:");
    const last = await scans.page(window, first.next, 500);
    expect(last.next).toBeNull();
    await scans.finishPage(window, last, []);
    const saved = await scans.openWindow();
    expect(saved.watermark).toBe(window.upper);
    const pending = await scans.page(saved);
    expect(pending.items.some((i) => i.productId === id)).toBe(false);
    const later = {
      ...saved,
      upper: new Date(Date.parse(window.upper) + 600_000).toISOString(),
    };
    const due = await scans.page(later, null, 500);
    expect(due.items.some((i) => i.productId === id)).toBe(true);
    await scans.finishPage(later, due, []);
    await scans.finishPage(window, first, [id]);
    expect(await client.searchState.findUnique({ where: { key } })).toBeNull();
    expect((await scans.openWindow()).watermark).toBe(later.upper);
  });

  it("backs off from one minute to one hour without spending embedding attempts", async () => {
    const id = await edited("2019-03-01T00:00:00Z");
    const window = await scans.openWindow();
    for (const [i, minutes] of [1, 2, 4, 8, 16, 32, 60, 60].entries()) {
      const scan = {
        ...window,
        upper: new Date(Date.parse(window.upper) + i * 3_700_000).toISOString(),
      };
      const page = await scans.page(scan, null, 500);
      await scans.finishPage(scan, page, [id]);
      const [state] = await sql<{ attempts: number; minutes: number }>(
        `
        SELECT (value->>'attempts')::int AS attempts,
          extract(epoch FROM ((value->>'due')::timestamp - updated_at))::int / 60 AS minutes
        FROM search_state WHERE key=$1`,
        [`thumbnail:${id}`],
      );
      expect(state).toEqual({ attempts: i + 1, minutes });
      window.watermark = scan.upper;
    }
  });

  it("does not lose failed work or its watermark when a retry write fails", async () => {
    const id = await edited("2019-01-01T00:00:00Z");
    const window = await scans.openWindow();
    const page = await scans.page(window, null, 500);
    expect(page.next).toBeNull();
    await sql(
      "ALTER TABLE search_state ADD CONSTRAINT reject_retry CHECK (key NOT LIKE 'thumbnail:%')",
    );
    try {
      await expect(scans.finishPage(window, page, [id])).rejects.toThrow(
        /reject_retry/,
      );
      expect((await scans.openWindow()).watermark).toBeNull();
    } finally {
      await sql("ALTER TABLE search_state DROP CONSTRAINT reject_retry");
    }
    await scans.finishPage(window, page, [id]);
    expect((await scans.openWindow()).watermark).toBe(window.upper);
  });

  it("honors backoff across overlap scans, re-reads changed URLs and clears deleted products", async () => {
    const id = await edited("2019-02-01T00:00:00Z");
    const removed = await edited("2019-02-02T00:00:00Z");
    const window = await scans.openWindow();
    const page = await scans.page(window, null, 500);
    await scans.finishPage(window, page, [id, removed]);
    const first = await scans.openWindow(true);
    expect(
      (await scans.page(first, null, 500)).items.some(
        (i) => i.productId === id,
      ),
    ).toBe(false);
    await sql(
      "UPDATE product SET image_url='replacement', updated_at='2019-02-03' WHERE id=$1",
      [id],
    );
    await sql("DELETE FROM product WHERE id=$1", [removed]);
    const next = {
      ...first,
      full: false,
      upper: new Date(Date.parse(window.upper) + 1000).toISOString(),
    };
    const changed = await scans.page(next, null, 500);
    const ids = changed.items.map((i) => i.productId);
    expect(ids).toContain(id);
    expect(ids).toContain(removed);
    expect(await scans.current(id)).toMatchObject({
      imageUrl: "replacement",
      linkedUrl: null,
    });
    expect(await scans.current(removed)).toBeNull();
    await scans.finishPage(next, changed, []);
    expect(
      await client.searchState.count({
        where: { key: { startsWith: "thumbnail:" } },
      }),
    ).toBe(0);
  });
});

describe.runIf(process.env.SEARCH_BENCH === "1")("benchmark", () => {
  it("product search stays fast at 100k assets", async () => {
    // Building the index once after the bulk insert is much faster than
    // maintaining it row by row (throwaway database)
    await sql("DROP INDEX IF EXISTS ix_asset_embedding_hnsw");
    await sql(
      `WITH assets AS (
         INSERT INTO asset (source, external_id, sha256, storage_key, content_type, bytes,
           ingest_generation, status)
         SELECT 'bench', 'bench-' || g, encode(sha256(('bench-' || g)::bytea), 'hex'),
           'assets/bench-' || g || '.webp', 'image/webp', 1, 1, 'embedded'
         FROM generate_series(1, 100000) g RETURNING id
       )
       INSERT INTO asset_embedding (asset_id, profile_id, ingest_generation, embedding)
       SELECT a.id, $1, 1, (SELECT array_agg(random() - 0.5) FROM generate_series(1, 768) WHERE a.id > 0)::halfvec(768)
       FROM assets a`,
      [profileId],
    );
    const built = performance.now();
    // Docker's default /dev/shm (64 MB) can't hold a parallel build's segment
    await sql("SET maintenance_work_mem = '512MB'");
    await sql("SET max_parallel_maintenance_workers = 0");
    await sql(
      "CREATE INDEX ix_asset_embedding_hnsw ON asset_embedding USING hnsw (embedding halfvec_cosine_ops)",
    );
    await sql("ANALYZE");
    const report: string[] = [
      `HNSW build: ${((performance.now() - built) / 1000).toFixed(0)} s`,
    ];

    const plan = await repo.explainAssetSearch(vector(1, 0.8, 7), {
      profileId,
      limit: 10,
    });
    expect(plan).toContain("ix_asset_embedding_hnsw");
    const assetTimings: number[] = [];
    for (let q = 0; q < 30; q++) {
      const start = performance.now();
      const { hits } = await repo.searchAssets(vector(q, 0.8, 900 + q), {
        profileId,
        limit: 10,
      });
      assetTimings.push(performance.now() - start);
      expect(hits).toHaveLength(10);
    }
    assetTimings.sort((x, y) => x - y);
    report.push(
      `asset search (HNSW): p50 ${assetTimings[15].toFixed(1)} ms, p95 ${assetTimings[28].toFixed(1)} ms`,
    );
    const catalog = readFileSync(
      join(root, "prisma/catalog/catalog.json"),
      "utf8",
    );
    // Only benchmark rows should participate when the full suite ran first.
    await sql(
      "UPDATE product SET status='Unavailable' WHERE status='Available'",
    );
    let failures = 0;
    for (const linked of [117, 5000, 20000]) {
      await sql("DELETE FROM product WHERE sku LIKE 'BENCH-%'");
      // Product n gets the n-th bench asset: one distinct asset per product
      await sql(
        `WITH catalog AS (
           SELECT item, n, count(*) OVER () AS size FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS c(item,n)
         ), p AS (
           INSERT INTO product (created_by, name, description, category, license, sku, image_url, estimated_price, download_urls, tags, status, updated_at)
           SELECT $1, item->>'name', item->>'description', item->>'category', item->>'license',
             'BENCH-' || g, 'https://example.com/b' || g, 1, '{}', '{}', 'Available', now()
           FROM generate_series(1,$2::int) g JOIN catalog ON (g-1) % size + 1 = n
           RETURNING id, image_url, substring(sku FROM 7)::int AS n
         ), a AS (
           SELECT id, row_number() OVER (ORDER BY id) AS n FROM asset WHERE source = 'bench'
         )
         INSERT INTO product_asset (product_id, asset_id, role, source_image_url)
         SELECT p.id, a.id, 'thumbnail', p.image_url FROM p JOIN a ON a.n = p.n`,
        [ownerId, linked, catalog],
      );
      await sql("ANALYZE product, product_asset");
      const [{ distinct }] = await sql<{ distinct: number }>(
        `SELECT count(DISTINCT pa.asset_id)::int AS distinct FROM product_asset pa
         JOIN product p ON p.id = pa.product_id WHERE p.sku LIKE 'BENCH-%'`,
      );
      expect(distinct).toBe(linked);
      for (const ingest of [false, true]) {
        const samples = [
          { text: "scan", categories: undefined },
          { text: "spnoge", categories: undefined },
          { text: "zzqxvjk", categories: undefined },
          { text: "ball", categories: ["Games & Toys"] },
        ];
        const times: number[][] = samples.map(() => []);
        let writes = 0;
        let errors = 0;
        let timeouts = 0;
        let done = false;
        // One query at a time. Pace to at most 4/s, report achieved rate.
        const start = performance.now();
        const writer = (async () => {
          while (ingest && !done) {
            await embeddedAsset(vector(writes, 0.8, 500 + writes));
            writes++;
            await delay(250);
          }
        })();
        const reader = async () => {
          try {
            for (let q = 0; q < 40; q++) {
              const i = q % samples.length;
              const t = performance.now();
              try {
                const hits = await repo.searchProducts({
                  ...samples[i],
                  vector: { profileId, embedding: vector(q, 0.8, 500 + q) },
                  limit: 200,
                });
                times[i].push(performance.now() - t);
                if (!hits.length || hits.length > 200)
                  throw new Error("Unexpected result count");
              } catch (error) {
                if (
                  sqlState(error) === "57014" ||
                  /timed? ?out/i.test(String(error))
                )
                  timeouts++;
                else errors++;
                if (errors + timeouts === 1) console.error(error);
              }
              await delay(Math.max(0, 250 - (performance.now() - t)));
            }
          } finally {
            done = true;
          }
        };
        await Promise.all([writer, reader()]);
        const seconds = (performance.now() - start) / 1000;
        const summary = times.map((values, i) => {
          values.sort((a, b) => a - b);
          const percentile = (fraction: number) =>
            values[Math.ceil(fraction * values.length) - 1]?.toFixed(1) ??
            "n/a";
          return `${samples[i].text} ${percentile(0.5)}/${percentile(0.95)}`;
        });
        report.push(
          `${linked} products, ${writes} writes in ${seconds.toFixed(1)}s, ${(40 / seconds).toFixed(2)} qps, ${timeouts} timeouts, ${errors} errors, p50/p95 ms: ${summary.join(", ")}`,
        );
        failures += errors + timeouts;
        if (ingest) expect(writes).toBeGreaterThan(0);
      }
    }
    const text = `Search at 100k assets\n  ${report.join("\n  ")}\n`;
    // Vitest hides console output of passing tests; the report goes to a file too
    if (process.env.SEARCH_BENCH_REPORT) {
      writeFileSync(process.env.SEARCH_BENCH_REPORT, text);
    }
    console.log(text);
    expect(failures).toBe(0);
  }, 1_800_000);
});
