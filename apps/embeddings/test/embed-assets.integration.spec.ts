/**
 * Contract tests (step 3.4): `embedAssets` against the real
 * SearchRepositoryService and PostgreSQL, with FakeEmbedder and in-memory
 * bytes. Works on its own `<database>_embed_test` database.
 *
 *   POSTGRES_HOST=localhost pnpm --filter @projectx/embeddings-app test:integration
 *
 * With S3_TEST_ENDPOINT (e.g. http://localhost:9000) and the S3_* credentials
 * it also does one round trip against RustFS.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  type Fence,
  PrismaService,
  SearchRepositoryService,
} from "@projectx/db";
import {
  BlobReadError,
  FakeEmbedder,
  ImageDecodeError,
  MemoryBlobReader,
  PriorityPermit,
  S3BlobReader,
} from "@projectx/embeddings";
import { S3StagingStore } from "@projectx/embeddings/ingestion";
import { ApplicationFailure } from "@temporalio/common";
import {
  MockActivityEnvironment,
  TestWorkflowEnvironment,
} from "@temporalio/testing";
import { bundleWorkflowCode, DefaultLogger, Worker } from "@temporalio/worker";
import { load } from "dotenv-mono";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { publishAsset } from "../../search/src/app/activities/publish-asset";
import { searchActivities } from "../../search/src/worker";

import {
  ingestAsset,
  repairAssets,
  runEmbeddingBatch,
} from "../../search/src/workflows";
import { Limiter } from "../src/common/limiter";
import {
  createEmbedAssets,
  type EmbedAssetsDeps,
} from "../src/image/embed-assets";

load();
const configuredUrl = process.env.DATABASE_URL;
if (!configuredUrl) throw new Error("DATABASE_URL is not set");
const testUrl = new URL(configuredUrl);
const configuredName = testUrl.pathname.slice(1);
testUrl.pathname = `/${configuredName}_embed_test`;
const testName = testUrl.pathname.slice(1);
if (!testName.endsWith("_test") || testName === configuredName) {
  throw new Error(`Refusing to run on ${testName}`);
}
const dbPackage = dirname(require.resolve("@projectx/db/package.json"));

let prisma: PrismaService;
let repo: SearchRepositoryService;
let profileId: number;
const embedder = new FakeEmbedder({
  onImage: (item) => {
    if (item.bytes[0] === 0xff) throw new ImageDecodeError("not an image");
  },
});
let counter = 0;
let dispatches = 0;
const dispatch = () => `contract-${++dispatches}/run/1`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sql = async <T>(text: string, values: unknown[] = []) =>
  (await prisma.$queryRawUnsafe(text, ...values)) as T[];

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
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
    stdio: "pipe",
  });
  process.env.DATABASE_URL = testUrl.toString();
  prisma = new PrismaService();
  repo = new SearchRepositoryService(prisma);
  profileId = await repo.ensureProfile(embedder.profile());
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
});

/** An asset admitted, published and stored, its bytes in `blobs` */
async function stored(
  blobs: MemoryBlobReader,
  bytes = new Uint8Array([1, 2, ++counter]),
) {
  const admission = await repo.admitAsset({
    source: "contract",
    externalId: `asset-${++counter}`,
  });
  if (admission.kind !== "admitted") throw new Error(admission.kind);
  const fence = {
    assetId: admission.assetId,
    generation: admission.generation,
  };
  const published = await repo.publishObject(fence, {
    sha256: sha(`${counter}-${randomUUID()}`),
    ext: "webp",
    contentType: "image/webp",
    bytes: bytes.length,
  });
  if (!published.ok) throw new Error(published.reason);
  expect((await repo.markStored(fence, published.value.storageKey)).ok).toBe(
    true,
  );
  blobs.put(published.value.storageKey, bytes);
  return { fence, storageKey: published.value.storageKey };
}

function activity(
  blobs: MemoryBlobReader,
  overrides: Partial<EmbedAssetsDeps> = {},
) {
  let duplicates = 0;
  const run = createEmbedAssets({
    repository: repo,
    embedder,
    permit: new PriorityPermit(),
    blobs,
    fetches: new Limiter(2),
    profileId,
    onDuplicate: () => {
      duplicates += 1;
    },
    ...overrides,
  });
  return {
    run: (items: Fence[], dispatchId = dispatch(), profile = profileId) =>
      new MockActivityEnvironment({ taskQueue: "embeddings-bulk" }).run<
        Parameters<typeof run>,
        Awaited<ReturnType<typeof run>>,
        typeof run
      >(run, {
        items,
        profileId: profile,
        dispatchId,
      }),
    duplicates: () => duplicates,
  };
}

const state = async (assetId: number) =>
  (
    await sql<{
      status: string;
      error_code: string | null;
      due: boolean;
      embeddings: number;
    }>(
      `SELECT status::text AS status, error_code, next_attempt_at IS NOT NULL AS due,
         (SELECT count(*)::int FROM asset_embedding e WHERE e.asset_id = a.id) AS embeddings
       FROM asset a WHERE id = $1`,
      [assetId],
    )
  )[0];

describe("embedAssets against the repository", () => {
  it("embeds and clears the repair deadline", async () => {
    const blobs = new MemoryBlobReader();
    const { fence } = await stored(blobs);
    const id = dispatch();
    await repo.beginAttempt([fence], id, 600);
    expect(await activity(blobs).run([fence], id)).toEqual({
      embedded: 1,
      failed: [],
      skipped: [],
    });
    expect(await state(fence.assetId)).toEqual({
      status: "embedded",
      error_code: null,
      due: false,
      embeddings: 1,
    });
  });

  it("skips stale, deleted and unpublished items", async () => {
    const blobs = new MemoryBlobReader();
    const stale = await stored(blobs);
    const deleted = await stored(blobs);
    expect((await repo.deleteAsset(deleted.fence)).ok).toBe(true);
    const admission = await repo.admitAsset({
      source: "contract",
      externalId: `asset-${++counter}`,
    });
    if (admission.kind !== "admitted") throw new Error(admission.kind);
    const unpublished = {
      assetId: admission.assetId,
      generation: admission.generation,
    };
    const result = await activity(blobs).run([
      { ...stale.fence, generation: stale.fence.generation - 1 },
      deleted.fence,
      unpublished,
    ]);
    expect(result).toEqual({
      embedded: 0,
      failed: [],
      skipped: [
        { assetId: stale.fence.assetId, reason: "stale" },
        { assetId: deleted.fence.assetId, reason: "deleted" },
        { assetId: unpublished.assetId, reason: "not_ready" },
      ],
    });
    expect(blobs.reads).toBe(0);
  });

  it("skips an item whose content is replaced mid-batch and leaves the new generation alone", async () => {
    let replaced: { generation: number } | undefined;
    const blobs = new MemoryBlobReader({
      onRead: async () => {
        if (replaced) return;
        const published = await repo.publishObject(item.fence, {
          sha256: sha(`replacement-${randomUUID()}`),
          ext: "webp",
          contentType: "image/webp",
          bytes: 3,
        });
        if (!published.ok) throw new Error(published.reason);
        replaced = { generation: published.value.generation };
      },
    });
    const item = await stored(blobs);
    const result = await activity(blobs).run([item.fence]);
    expect(result.skipped).toEqual([
      { assetId: item.fence.assetId, reason: "stale" },
    ]);
    expect(replaced?.generation).toBe(item.fence.generation + 1);
    expect(await state(item.fence.assetId)).toMatchObject({
      status: "admitted",
      embeddings: 0,
    });
  });

  it("marks undecodable bytes failed terminally", async () => {
    const blobs = new MemoryBlobReader();
    const { fence } = await stored(blobs, new Uint8Array([0xff, 0, 0]));
    const result = await activity(blobs).run([fence]);
    expect(result.failed).toEqual([
      { assetId: fence.assetId, code: "decode_failed", retryable: false },
    ]);
    expect(await state(fence.assetId)).toMatchObject({
      status: "failed",
      due: false,
    });
  });

  it("retries a storage timeout in the next dispatch and embeds it", async () => {
    let down = true;
    const blobs = new MemoryBlobReader({
      onRead: () => {
        if (down) throw new BlobReadError("fetch_timeout", "slow store");
      },
    });
    const { fence } = await stored(blobs);
    const first = dispatch();
    await repo.beginAttempt([fence], first, 600);
    const failed = await activity(blobs).run([fence], first);
    expect(failed.failed).toEqual([
      { assetId: fence.assetId, code: "fetch_timeout", retryable: true },
    ]);
    down = false;
    // A restart of the same dispatch leaves it to the next one
    expect((await activity(blobs).run([fence], first)).embedded).toBe(0);
    const second = dispatch();
    await repo.beginAttempt([fence], second, 600);
    expect((await activity(blobs).run([fence], second)).embedded).toBe(1);
    expect(await state(fence.assetId)).toMatchObject({
      status: "embedded",
      error_code: null,
      due: false,
    });
  });

  it("fails on a profile mismatch before any write", async () => {
    const blobs = new MemoryBlobReader();
    const { fence } = await stored(blobs);
    const error = await activity(blobs)
      .run([fence], dispatch(), profileId + 1000)
      .catch((e: unknown) => e);
    expect((error as ApplicationFailure).type).toBe("ProfileMismatch");
    expect(blobs.reads).toBe(0);
    expect(await state(fence.assetId)).toMatchObject({
      status: "stored",
      embeddings: 0,
    });
  });

  it("gives the complete result after an infrastructure failure and a rescheduled attempt", async () => {
    const blobs = new MemoryBlobReader();
    const items = await Promise.all(
      Array.from({ length: 8 }, () => stored(blobs)),
    );
    const fences = items.map((i) => i.fence);
    let calls = 0;
    const flaky = new Proxy(repo, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key !== "writeEmbedding") return value;
        return (
          ...args: Parameters<SearchRepositoryService["writeEmbedding"]>
        ) => {
          if (++calls === 5) throw new Error("database unreachable");
          return target.writeEmbedding(...args);
        };
      },
    });
    const id = dispatch();
    await repo.beginAttempt(fences, id, 600);
    const error = await activity(blobs, { repository: flaky })
      .run(fences, id)
      .catch((e: unknown) => e);
    expect(String(error)).toContain("database unreachable");
    expect(await activity(blobs).run(fences, id)).toEqual({
      embedded: 8,
      failed: [],
      skipped: [],
    });
  });

  it("a batch and a repair embedding the same item end in one embedding and one duplicate", async () => {
    const blobs = new MemoryBlobReader({ delayMs: 50 });
    const { fence } = await stored(blobs);
    const shared = { permit: new PriorityPermit(), fetches: new Limiter(2) };
    const batch = activity(blobs, shared);
    const repair = activity(blobs, shared);
    const results = await Promise.all([
      batch.run([fence]),
      repair.run([fence]),
    ]);
    expect(results.map((r) => r.embedded)).toEqual([1, 1]);
    expect(batch.duplicates() + repair.duplicates()).toBe(1);
    expect(await state(fence.assetId)).toMatchObject({
      status: "embedded",
      embeddings: 1,
    });
  });
});

describe.skipIf(!process.env.S3_TEST_ENDPOINT)(
  "S3BlobReader against RustFS",
  () => {
    const options = {
      endpoint: process.env.S3_TEST_ENDPOINT,
      region: process.env.S3_REGION ?? "us-east-1",
      bucket: process.env.S3_BUCKET ?? "projectx-assets",
      forcePathStyle: true,
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    };
    it("publishes a download once and resumes from PostgreSQL after a lost result", async () => {
      const Bucket = options.bucket;
      const client = new S3Client({
        ...options,
        credentials: {
          accessKeyId: options.accessKeyId ?? "",
          secretAccessKey: options.secretAccessKey ?? "",
        },
      });
      const store = new S3StagingStore({ ...options, client });
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      // Make the content key unique even across fresh test databases.
      const bytes = Buffer.concat([png, Buffer.from(randomUUID())]);
      const download = vi.fn(async () => bytes);
      const admission = await repo.admitAsset({
        source: "contract",
        externalId: randomUUID(),
        originUrl: "https://example.test/image.png",
      });
      if (admission.kind !== "admitted") throw new Error(admission.kind);
      const { assetId, generation } = admission;
      const fence = { assetId, generation };
      const dispatchId = dispatch();
      const destination = `assets/${assetId}-${generation}-${createHash("sha256").update(bytes).digest("hex")}.png`;
      try {
        await repo.beginAttempt([fence], dispatchId, 900);
        const run = () =>
          publishAsset(
            { repository: repo, store, profileId, download },
            fence,
            dispatchId,
            new AbortController().signal,
          );
        const expected = { kind: "stored", generation, profileId };
        expect(await run()).toEqual(expected);
        expect(await repo.ingestionSource(fence)).toEqual({
          ok: true,
          value: { kind: "stored" },
        });
        expect(await store.get(destination)).toEqual(new Uint8Array(bytes));
        expect(await run()).toEqual(expected);
        expect(download).toHaveBeenCalledTimes(1);
      } finally {
        await client.send(
          new DeleteObjectCommand({ Bucket, Key: destination }),
        );
        client.destroy();
      }
    });
    it("copies only the inspected bytes and deletes staging idempotently", async () => {
      const Bucket = options.bucket;
      const client = new S3Client({
        ...options,
        credentials: {
          accessKeyId: options.accessKeyId ?? "",
          secretAccessKey: options.secretAccessKey ?? "",
        },
      });
      const store = new S3StagingStore({ ...options, client });
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      const key = await store.stage(png);
      let destination: string | undefined;
      try {
        const image = await store.inspect(key);
        expect(image.object.contentType).toBe("image/png");
        destination = `assets/${Date.now()}-1-${image.object.sha256}.png`;
        await image.copyTo(destination);
        await image.copyTo(destination);
        expect(await store.get(destination)).toEqual(new Uint8Array(png));
        // What the orphan sweep reads and deletes
        const before = destination.replace(/-1-.*/, "-0");
        const { objects } = await store.listPublished(before);
        expect(objects[0]?.key).toBe(destination);
        expect(Date.now() - Number(objects[0]?.modifiedAt)).toBeLessThan(
          60_000,
        );
        const following = (await store.listPublished(destination)).objects[0];
        expect(following?.key).not.toBe(destination);
        await store.deletePublished(destination);
        await store.deletePublished(destination);
        expect((await store.listPublished(before)).objects[0]).toEqual(
          following,
        );
        await image.copyTo(destination);
        expect(
          (
            await client.send(
              new HeadObjectCommand({ Bucket, Key: destination }),
            )
          ).ContentType,
        ).toBe("image/png");
        // Simulate a source change between inspection and the next copy.
        await client.send(
          new PutObjectCommand({
            Bucket,
            Key: key,
            Body: Buffer.from("changed"),
          }),
        );
        await expect(image.copyTo(destination)).rejects.toMatchObject({
          cause: { $metadata: { httpStatusCode: 412 } },
        });
        expect(await store.get(destination)).toEqual(new Uint8Array(png));
        await store.discard(key);
        await expect(store.inspect(key)).rejects.toMatchObject({
          kind: "object_missing",
        });
      } finally {
        await store.discard(key);
        if (destination)
          await client.send(
            new DeleteObjectCommand({ Bucket, Key: destination }),
          );
        client.destroy();
      }
    });
    it("reads an object back and reports a missing one", async () => {
      const client = new S3Client({
        endpoint: options.endpoint,
        region: options.region,
        forcePathStyle: true,
        credentials: {
          accessKeyId: options.accessKeyId ?? "",
          secretAccessKey: options.secretAccessKey ?? "",
        },
      });
      const key = `staging/contract-${randomUUID()}.bin`;
      const bytes = new Uint8Array([7, 8, 9]);
      await client.send(
        new PutObjectCommand({ Bucket: options.bucket, Key: key, Body: bytes }),
      );
      const reader = new S3BlobReader(options);
      expect(await reader.get(key)).toEqual(bytes);
      const missing = await reader
        .get(`${key}.missing`)
        .catch((e: unknown) => e);
      expect((missing as BlobReadError).kind).toBe("object_missing");
      const small = new S3BlobReader({ ...options, maxBytes: 2 });
      expect(
        ((await small.get(key).catch((e: unknown) => e)) as BlobReadError).kind,
      ).toBe("too_large");
    });
  },
);

describe("batch workflow across the search and embedding workers", () => {
  let env: TestWorkflowEnvironment;
  let workflowBundle: { code: string };
  beforeAll(async () => {
    env = await TestWorkflowEnvironment.createTimeSkipping();
    workflowBundle = await bundleWorkflowCode({
      workflowsPath: resolve(__dirname, "../../search/src/workflows/index.ts"),
      logger: new DefaultLogger("ERROR"),
    });
  });
  afterAll(async () => {
    await env?.teardown();
  });

  function searchWorker(
    store = new S3StagingStore({
      bucket: "unused",
      region: "us-east-1",
      forcePathStyle: true,
    }),
  ) {
    return Worker.create({
      connection: env.nativeConnection,
      taskQueue: "search",
      workflowBundle,
      activities: searchActivities(
        prisma,
        store,
        profileId,
        [],
        async () => {},
      ),
    });
  }

  it("rejects stale repair profiles before scanning or claiming an asset", async () => {
    const activities = searchActivities(
      prisma,
      new S3StagingStore({
        bucket: "unused",
        region: "us-east-1",
        forcePathStyle: true,
      }),
      profileId,
      [],
      async () => {},
    );
    await expect(activities.repairPage(profileId + 1, 0)).rejects.toThrow(
      "Unexpected repair profile",
    );
    expect(() =>
      activities.beginRepair(
        { assetId: 1, generation: 1 },
        randomUUID(),
        profileId + 1,
      ),
    ).toThrow("Unexpected repair profile");
  });

  function imageWorker(lane: "bulk" | "interactive", deps: EmbedAssetsDeps) {
    return Worker.create({
      connection: env.nativeConnection,
      taskQueue: `embeddings-${lane}`,
      shutdownGraceTime: "0s",
      activities: { embedAssets: createEmbedAssets(deps) },
    });
  }

  it.skipIf(!process.env.S3_TEST_ENDPOINT).each([false, true])(
    "publishes and embeds a staged image on one private dispatch (repair=%s)",
    async (repair) => {
      const Bucket = process.env.S3_BUCKET ?? "projectx-assets";
      const options = {
        endpoint: process.env.S3_TEST_ENDPOINT,
        region: process.env.S3_REGION ?? "us-east-1",
        forcePathStyle: true,
      };
      const client = new S3Client({
        ...options,
        credentials: {
          accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
          secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
        },
      });
      const store = new S3StagingStore({ ...options, client, bucket: Bucket });
      const bytes = Buffer.concat([
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
        Buffer.from(randomUUID()),
      ]);
      const stagingKey = await store.stage(bytes);
      const originUrl = `https://example.test/private?token=${randomUUID()}`;
      let destination: string | undefined;
      try {
        const admission = await repo.admitAsset({
          source: "contract",
          externalId: randomUUID(),
          stagingKey,
          originUrl,
        });
        if (admission.kind !== "admitted") throw new Error(admission.kind);
        const { assetId, generation } = admission;
        const fence = { assetId, generation };
        destination = `assets/${assetId}-${generation}-${createHash("sha256").update(bytes).digest("hex")}.png`;
        const publishedKey = destination;
        const search = await searchWorker(store);
        const interactive = await imageWorker(repair ? "bulk" : "interactive", {
          blobs: store,
          permit: new PriorityPermit(),
          profileId,
          repository: repo,
          fetches: new Limiter(2),
          embedder,
        });
        await search.runUntil(() =>
          interactive.runUntil(async () => {
            if (repair) {
              await sql(
                "UPDATE asset SET next_attempt_at=now()-interval '1 minute' WHERE id=$1",
                [assetId],
              );
              await env.client.workflow.execute(repairAssets, {
                taskQueue: "search",
                workflowId: randomUUID(),
                args: [{ profileId }],
              });
            }
            const handle = repair
              ? env.client.workflow.getHandle(`ingest-${assetId}`)
              : await env.client.workflow.start(ingestAsset, {
                  workflowId: `ingest-${assetId}`,
                  taskQueue: "search",
                  args: [fence],
                });
            await handle.result();
            expect(await state(assetId)).toMatchObject({
              status: "embedded",
              embeddings: 1,
              due: false,
            });
            expect(
              await sql("SELECT attempts FROM asset WHERE id=$1", [assetId]),
            ).toEqual([{ attempts: 1 }]);
            expect(await store.get(publishedKey)).toEqual(
              new Uint8Array(bytes),
            );
            await expect(store.inspect(stagingKey)).rejects.toMatchObject({
              kind: "object_missing",
            });
            const history = await handle.fetchHistory();
            const payloads = (history.events ?? [])
              .flatMap((e) => [
                ...(e.activityTaskScheduledEventAttributes?.input?.payloads ??
                  []),
                ...(e.activityTaskCompletedEventAttributes?.result?.payloads ??
                  []),
              ])
              .map((p) => Buffer.from(p.data ?? []).toString());
            const recorded = payloads.join("");
            const inputs = (activity: string) =>
              (history.events ?? [])
                .map((event) => event.activityTaskScheduledEventAttributes)
                .find((task) => task?.activityType?.name === activity)
                ?.input?.payloads?.map((payload) =>
                  JSON.parse(Buffer.from(payload.data ?? []).toString()),
                );
            const dispatchId = inputs("stageAndHash")?.[1];
            expect(dispatchId).toEqual(expect.any(String));
            expect(inputs("embedAssets")?.[0]).toMatchObject({
              dispatchId,
              profileId,
              items: [fence],
            });
            for (const value of [
              originUrl,
              stagingKey,
              publishedKey,
              bytes.toString("base64"),
            ])
              expect(recorded).not.toContain(value);
            await Worker.runReplayHistory({ workflowBundle }, history);
          }),
        );
      } finally {
        await store.discard(stagingKey);
        if (destination)
          await client.send(
            new DeleteObjectCommand({ Bucket, Key: destination }),
          );
        client.destroy();
      }
    },
    60000,
  );

  it("gives an interactive arrival the next inference during a batch of 500", async () => {
    const blobs = new MemoryBlobReader();
    // Limit fixture writes to the size of the Prisma connection pool.
    const bulk: Fence[] = [];
    for (let i = 0; i < 50; i++) {
      const chunk = await Promise.all(
        Array.from({ length: 10 }, () => stored(blobs, new Uint8Array([1]))),
      );
      bulk.push(...chunk.map((item) => item.fence));
    }
    const single = await stored(blobs, new Uint8Array([2]));
    const permit = new PriorityPermit();
    const order: number[] = [];
    const deps = {
      blobs,
      permit,
      profileId,
      repository: repo,
      fetches: new Limiter(2),
      embedder: new FakeEmbedder({
        onImage: async ({ bytes }) => {
          order.push(bytes[0] ?? 0);
          if (order.length === 1) {
            await vi.waitFor(
              () => expect(permit.waiting("interactive")).toBe(1),
              { timeout: 15000 },
            );
          }
        },
      }),
    };
    const search = await searchWorker();
    const background = await imageWorker("bulk", deps);
    const foreground = await imageWorker("interactive", deps);
    await search.runUntil(() =>
      background.runUntil(() =>
        foreground.runUntil(async () => {
          const batch = await env.client.workflow.start(runEmbeddingBatch, {
            workflowId: "bulk-500",
            taskQueue: "search",
            args: [{ profileId, items: bulk }],
          });
          await vi.waitFor(() => expect(order).toHaveLength(1), {
            timeout: 15000,
          });
          const one = await env.client.workflow.execute(runEmbeddingBatch, {
            workflowId: "interactive",
            taskQueue: "search",
            args: [{ profileId, items: [single.fence], lane: "interactive" }],
          });
          expect(one).toEqual([{ fence: single.fence, outcome: "embedded" }]);
          expect(await batch.result()).toEqual(
            bulk.map((fence) => ({ fence, outcome: "embedded" })),
          );
          expect(order).toEqual([1, 2, ...Array(499).fill(1)]);
          const rows = await sql<{ n: number }>(
            "SELECT count(*)::int AS n FROM asset WHERE id=ANY($1) AND attempts=1 AND next_attempt_at IS NULL",
            [[...bulk, single.fence].map((f) => f.assetId)],
          );
          expect(rows).toEqual([{ n: 501 }]);

          const { events } = await batch.fetchHistory();
          const results = (events ?? []).flatMap(
            (event) =>
              event.activityTaskCompletedEventAttributes?.result?.payloads ??
              [],
          );
          expect(results).toHaveLength(3);
          for (const payload of results)
            expect(payload.data?.byteLength).toBeLessThan(256 * 1024);
        }),
      ),
    );
  });

  it("resumes only the unfinished read after worker shutdown without charging another attempt", async () => {
    const blobs = new MemoryBlobReader();
    const done = await stored(blobs);
    const pending = await stored(blobs);
    const items = [done.fence, pending.fence];
    const slow = new MemoryBlobReader({ delayMs: 60000 });
    const deps: EmbedAssetsDeps = {
      blobs: {
        get: (key, signal) =>
          key === pending.storageKey
            ? slow.get(key, signal)
            : blobs.get(key, signal),
      },
      permit: new PriorityPermit(),
      profileId,
      repository: repo,
      fetches: new Limiter(2),
      embedder,
    };
    const search = await searchWorker();
    await search.runUntil(async () => {
      const first = await imageWorker("bulk", deps);
      const handle = await env.client.workflow.start(runEmbeddingBatch, {
        workflowId: "restart",
        taskQueue: "search",
        args: [{ profileId, items }],
      });
      const running = first.run();
      try {
        await vi.waitFor(
          async () => {
            expect(slow.reads).toBe(1);
            expect(await state(done.fence.assetId)).toMatchObject({
              status: "embedded",
            });
          },
          { timeout: 15000 },
        );
      } finally {
        first.shutdown();
        await running;
      }
      expect(await state(pending.fence.assetId)).toMatchObject({
        status: "stored",
        error_code: null,
        embeddings: 0,
      });
      expect(blobs.reads).toBe(1);
      const second = await imageWorker("bulk", { ...deps, blobs });
      await second.runUntil(async () => {
        expect(await handle.result()).toEqual(
          items.map((fence) => ({ fence, outcome: "embedded" })),
        );
        expect(blobs.reads).toBe(2);
        expect(
          await sql("SELECT attempts, error_code FROM asset WHERE id=ANY($1)", [
            items.map((item) => item.assetId),
          ]),
        ).toEqual([
          { attempts: 1, error_code: null },
          { attempts: 1, error_code: null },
        ]);
        const { events } = await handle.fetchHistory();
        const scheduled = (events ?? []).flatMap((event) => {
          const activity = event.activityTaskScheduledEventAttributes;
          if (activity?.activityType?.name !== "embedAssets") return [];
          const data = activity.input?.payloads?.[0]?.data;
          if (!data) throw new Error("Missing embedding input");
          return [
            JSON.parse(Buffer.from(data).toString()) as {
              items: Fence[];
              dispatchId: string;
            },
          ];
        });
        expect(scheduled.map((call) => call.items)).toEqual([
          items,
          [pending.fence],
        ]);
        const id = `restart/${handle.firstExecutionRunId}/1`;
        expect(scheduled.map((call) => call.dispatchId)).toEqual([id, id]);
      });
    });
  });
});
