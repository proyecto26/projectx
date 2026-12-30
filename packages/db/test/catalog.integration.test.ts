/**
 * Upgrades from the first migration with and without data in retired tables.
 * Also checks that seeding the 3D catalog preserves existing orders.
 *
 * Needs a running Postgres (docker compose up db). Both upgrade paths use
 * disposable databases and never write to the configured one.
 *
 *   pnpm --filter @projectx/db test:integration
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { load } from "dotenv-mono";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import "reflect-metadata";
import { type CreateOrderDto, ProductUnavailableError } from "@projectx/models";

import { PrismaClient } from "../generated/prisma/client";
import { LEGACY_SKUS, seedCatalog } from "../prisma/catalog/seed-catalog";
import type { CatalogEntry } from "../prisma/catalog/types";
import { OrderRepositoryService } from "../src/lib/order/order-repository.service";
import type { PrismaService } from "../src/lib/prisma.service";

load();
const root = join(__dirname, "..");
const configuredUrl = process.env.DATABASE_URL;
if (!configuredUrl) throw new Error("DATABASE_URL is not set");

const testName = `projectx_${randomUUID()}_test`;
const testUrl = new URL(configuredUrl);
testUrl.pathname = `/${testName}`;

const catalog: CatalogEntry[] = JSON.parse(
  readFileSync(join(root, "prisma", "catalog", "catalog.json"), "utf8"),
);
const migrations = join(root, "prisma", "migrations");
const initMigration = "20241023162736_init";

const removeUnused = "20261229000000_remove_unused_tables";
const retiredTables = [
  "manufacturer",
  "manufacturer_price",
  "review",
  "permission",
  "role_permission",
];

const prisma = (url: string, ...args: string[]) =>
  execFileSync("pnpm", ["exec", "prisma", ...args], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });

async function query<T>(url: string, sql: string, params: unknown[] = []) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** Products in the configured database, which the test must not touch */
async function configuredProducts() {
  const [row] = await query<{ count: string; updated: string | null }>(
    configuredUrl as string,
    'SELECT count(*) AS count, max(updated_at)::text AS updated FROM "product"',
  );
  return row;
}

let before: Awaited<ReturnType<typeof configuredProducts>>;
let pool: Pool;
let client: PrismaClient;
let fixture: Awaited<ReturnType<typeof legacyCatalog>>;
const admin = new URL(configuredUrl);
admin.pathname = "/postgres";
admin.search = "";

async function legacyCatalog(url: string) {
  const init = readFileSync(
    join(migrations, initMigration, "migration.sql"),
    "utf8",
  );
  await query(url, init);
  prisma(url, "migrate", "resolve", "--applied", initMigration);

  const [owner] = await query<{ id: number }>(
    url,
    `INSERT INTO "user" (email, status, updated_at) VALUES ('owner@test.dev', 'Active', now()) RETURNING id`,
  );
  await query(
    url,
    `WITH admin AS (
       INSERT INTO role (name, updated_at) VALUES ('Admin', now()) RETURNING id
     ) INSERT INTO user_role (user_id, role_id) SELECT $1, id FROM admin`,
    [owner.id],
  );
  const legacyIds: Record<string, number> = {};
  for (const sku of LEGACY_SKUS) {
    const [product] = await query<{ id: number }>(
      url,
      `INSERT INTO "product" (created_by, name, sku, estimated_price, download_urls, tags, status, updated_at)
       VALUES ($1, $2, $3, 99.99, '{}', '{}', 'Available', now()) RETURNING id`,
      [owner.id, `Legacy ${sku}`, sku],
    );
    legacyIds[sku] = product.id;
  }
  const [order] = await query<{ id: number }>(
    url,
    `INSERT INTO "order" (reference_id, user_id, total_price, tax_amount, shipping_cost, status, updated_at)
     VALUES ('legacy-order', $1, 209.98, 0, 10, 'Confirmed', now()) RETURNING id`,
    [owner.id],
  );
  const orderItemIds: number[] = [];
  for (const sku of ["TECH-001", "AUDIO-001"]) {
    const [item] = await query<{ id: number }>(
      url,
      `INSERT INTO "order_item" (order_id, product_id, quantity, price_at_purchase, updated_at)
       VALUES ($1, $2, 1, 99.99, now()) RETURNING id`,
      [order.id, legacyIds[sku]],
    );
    orderItemIds.push(item.id);
  }
  await query(
    url,
    `INSERT INTO payment (order_id, provider, status, transaction_id, amount, updated_at)
     VALUES ($1, 'fixture', 'Completed', 'legacy-payment', 209.98, now())`,
    [order.id],
  );
  return { ownerId: owner.id, orderId: order.id, orderItemIds, legacyIds };
}

async function expectUpgraded(url: string, legacy: typeof fixture) {
  const [schema] = await query(
    url,
    `SELECT ARRAY(SELECT name FROM unnest($1::text[]) AS name
                  WHERE to_regclass(name) IS NOT NULL) AS remaining,
            to_regtype('"ManufacturerStatus"')::text AS status,
            EXISTS (SELECT FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'order_item'
                    AND column_name = 'manufacturer_id') AS link`,
    [retiredTables],
  );
  expect(schema).toEqual({ remaining: [], status: null, link: false });

  const rows = await query(
    url,
    `SELECT u.id AS owner, r.name AS role, o.id AS purchase, o.status,
            p.transaction_id, p.status AS payment, p.amount, i.id AS item,
            i.product_id, i.price_at_purchase
     FROM "user" u JOIN user_role ur ON u.id = ur.user_id
     JOIN role r ON r.id = ur.role_id
     JOIN "order" o ON o.user_id = u.id
     JOIN payment p ON p.order_id = o.id
     JOIN order_item i ON i.order_id = o.id
     WHERE u.status = 'Active' AND u.deleted_at IS NULL
     ORDER BY i.id`,
  );
  expect(rows).toEqual(
    ["TECH-001", "AUDIO-001"].map((sku, index) => ({
      owner: legacy.ownerId,
      role: "Admin",
      purchase: legacy.orderId,
      status: "Confirmed",
      transaction_id: "legacy-payment",
      payment: "Completed",
      amount: "209.98",
      item: legacy.orderItemIds[index],
      product_id: legacy.legacyIds[sku],
      price_at_purchase: "99.99",
    })),
  );
  const products = await query<{ sku: string; id: number }>(
    url,
    "SELECT sku, id FROM product",
  );
  expect(Object.fromEntries(products.map(({ sku, id }) => [sku, id]))).toEqual(
    legacy.legacyIds,
  );
}

beforeAll(async () => {
  before = await configuredProducts();
  await query(admin.toString(), `CREATE DATABASE "${testName}"`);
  fixture = await legacyCatalog(testUrl.toString());
  prisma(testUrl.toString(), "migrate", "deploy");
  pool = new Pool({ connectionString: testUrl.toString() });
  client = new PrismaClient({ adapter: new PrismaPg(pool) });
}, 120_000);

afterAll(async () => {
  await client?.$disconnect();
  await pool?.end();
  await query(
    admin.toString(),
    `DROP DATABASE IF EXISTS "${testName}" WITH (FORCE)`,
  );
});

describe("removing unused tables", () => {
  it("preserves the admin, catalog, order and payment when the retired tables are empty", async () => {
    await expectUpgraded(testUrl.toString(), fixture);
  });

  it("reports every populated table and order link, then recovers after cleanup", async () => {
    const name = `projectx_${randomUUID()}_test`;
    const blocked = new URL(testUrl);
    blocked.pathname = `/${name}`;
    const url = blocked.toString();
    await query(admin.toString(), `CREATE DATABASE "${name}"`);
    try {
      const legacy = await legacyCatalog(url);
      await query(
        url,
        `
        INSERT INTO manufacturer (name, status, "userId", updated_at)
          SELECT 'Maker', 'Active', id, now() FROM "user";
        INSERT INTO manufacturer_price (manufacturer_id, product_id, price, updated_at)
          SELECT m.id, p.id, 80, now() FROM manufacturer m CROSS JOIN product p WHERE p.sku = 'TECH-001';
        UPDATE order_item SET manufacturer_id = (SELECT id FROM manufacturer);
        INSERT INTO review (order_item_id, manufacturer_id, user_id, item_rating, communication_rating, shipping_rating, updated_at)
          SELECT i.id, i.manufacturer_id, o.user_id, 5, 4, 3, now()
          FROM order_item i JOIN "order" o ON o.id = i.order_id ORDER BY i.id LIMIT 1;
        INSERT INTO permission (name, updated_at) VALUES ('legacy', now());
        INSERT INTO role_permission (role_id, permission_id) SELECT r.id, p.id FROM role r CROSS JOIN permission p;
      `,
      );
      let failure = "";
      try {
        prisma(url, "migrate", "deploy");
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        failure = error.message;
      }
      expect(failure).toContain(removeUnused);
      const blockers = [...retiredTables, "order_item.manufacturer_id"];
      expect(failure).toContain(`Data found in ${blockers.join(", ")}`);
      for (const table of retiredTables) {
        expect(
          await query(url, `SELECT count(*)::int AS rows FROM "${table}"`),
        ).toEqual([{ rows: 1 }]);
      }
      expect(
        await query(
          url,
          "SELECT id FROM order_item WHERE manufacturer_id IS NOT NULL ORDER BY id",
        ),
      ).toEqual(legacy.orderItemIds.map((id) => ({ id })));

      await query(
        url,
        `
        DELETE FROM role_permission;
        DELETE FROM permission;
        DELETE FROM review;
        UPDATE order_item SET manufacturer_id = NULL;
        DELETE FROM manufacturer_price;
        DELETE FROM manufacturer;
      `,
      );
      prisma(url, "migrate", "resolve", "--rolled-back", removeUnused);
      prisma(url, "migrate", "deploy");
      await expectUpgraded(url, legacy);
    } finally {
      await query(admin.toString(), `DROP DATABASE "${name}" WITH (FORCE)`);
    }
  }, 120_000);
});

describe("catalog seed on an existing database", () => {
  it("backfills the weighted document for existing products", async () => {
    const rows = await query<{ sku: string }>(
      testUrl.toString(),
      `SELECT sku FROM product
       WHERE search_document @@ to_tsquery('product_search', 'legacy:A')`,
    );
    expect(rows.map(({ sku }) => sku).sort()).toEqual([...LEGACY_SKUS].sort());
  });

  it("creates the catalog and discontinues the legacy products", async () => {
    const result = await seedCatalog(client, fixture.ownerId, catalog);
    expect(result).toEqual({
      created: catalog.length,
      updated: 0,
      discontinued: LEGACY_SKUS.length,
    });
    expect(await client.product.count({ where: { status: "Available" } })).toBe(
      catalog.length,
    );
  });

  it("updates in place when it runs again", async () => {
    const result = await seedCatalog(client, fixture.ownerId, catalog);
    expect(result).toEqual({
      created: 0,
      updated: catalog.length,
      discontinued: 0,
    });
    expect(await client.product.count()).toBe(
      catalog.length + LEGACY_SKUS.length,
    );
  });

  it("keeps local edits and visibility through a catalog refresh", async () => {
    const sku = catalog[0].sku;
    const product = await client.product.findUniqueOrThrow({ where: { sku } });
    try {
      await client.product.update({
        where: { sku },
        data: {
          name: "Store edition",
          managedByStore: true,
          status: "Unavailable",
          estimatedPrice: 18.42,
        },
      });
      await seedCatalog(client, fixture.ownerId, catalog);
      const edited = await client.product.findUniqueOrThrow({ where: { sku } });
      expect(edited.name).toEqual("Store edition");
      expect(edited.status).toEqual("Unavailable");
      expect(edited.estimatedPrice.toNumber()).toEqual(18.42);
      expect(edited.id).toEqual(product.id);
    } finally {
      await client.product.update({
        where: { sku },
        data: { managedByStore: false },
      });
      await seedCatalog(client, fixture.ownerId, catalog);
    }
  });

  it("applies catalog changes on the next run", async () => {
    const [first, ...rest] = catalog;
    const renamed = { ...first, name: `${first.name} (edited)` };
    await seedCatalog(client, fixture.ownerId, [renamed, ...rest]);
    const product = await client.product.findUnique({
      where: { sku: first.sku },
    });
    expect(product?.name).toBe(renamed.name);
    await seedCatalog(client, fixture.ownerId, catalog);
  });

  it("discontinues a product removed from the catalog, and restores it", async () => {
    const removed = catalog[catalog.length - 1];
    const result = await seedCatalog(
      client,
      fixture.ownerId,
      catalog.slice(0, -1),
    );
    expect(result.discontinued).toBe(1);
    const before = await client.product.findUnique({
      where: { sku: removed.sku },
      select: { id: true, status: true },
    });
    expect(before?.status).toBe("Discontinued");

    await seedCatalog(client, fixture.ownerId, catalog);
    const after = await client.product.findUnique({
      where: { sku: removed.sku },
      select: { id: true, status: true },
    });
    expect(after).toEqual({ id: before?.id, status: "Available" });
  });

  it("keeps the legacy products, their orders and prices", async () => {
    const legacy = await client.product.findMany({
      where: { sku: { in: LEGACY_SKUS } },
      select: { id: true, sku: true, status: true },
    });
    expect(Object.fromEntries(legacy.map((p) => [p.sku, p.id]))).toEqual(
      fixture.legacyIds,
    );
    expect(legacy.every((p) => p.status === "Discontinued")).toBe(true);

    const items = await client.orderItem.findMany({
      where: { orderId: fixture.orderId },
      orderBy: { id: "asc" },
    });
    expect(items.map((item) => item.id)).toEqual(fixture.orderItemIds);
    expect(items.map((item) => item.productId)).toEqual([
      fixture.legacyIds["TECH-001"],
      fixture.legacyIds["AUDIO-001"],
    ]);
    expect(items.map((item) => item.priceAtPurchase.toString())).toEqual([
      "99.99",
      "99.99",
    ]);
  });

  it("stores the catalog fields", async () => {
    const product = await client.product.findUnique({
      where: { sku: "AT-01" },
    });
    expect(product).toMatchObject({
      license: "CC-BY-4.0",
      formats: ["glb", "stl"],
      credit: expect.stringContaining("Atech"),
    });
    expect(product?.attributes).toMatchObject({ source: "atech" });
  });

  it("leaves the configured database alone", async () => {
    expect(await configuredProducts()).toEqual(before);
  });
});

describe("placing orders against the catalog", () => {
  const orders = () =>
    new OrderRepositoryService(client as unknown as PrismaService);
  const orderFor = (referenceId: string, productIds: number[]) =>
    ({
      referenceId,
      shippingAddress: "",
      billingAddress: "",
      items: productIds.map((productId) => ({ productId, quantity: 1 })),
    }) as unknown as CreateOrderDto;

  let available: number;
  let unavailable: number;
  beforeAll(async () => {
    const [first, second] = await client.product.findMany({
      where: { status: "Available" },
      orderBy: { id: "asc" },
      take: 2,
      select: { id: true },
    });
    available = first.id;
    unavailable = second.id;
    await client.product.update({
      where: { id: unavailable },
      data: { status: "Unavailable" },
    });
  });

  it("finds missing, unavailable and discontinued products", async () => {
    const discontinued = fixture.legacyIds["TECH-001"];
    const missing = 999_999;
    expect(
      await orders().findUnavailableProductIds([
        available,
        discontinued,
        unavailable,
        missing,
        discontinued,
      ]),
    ).toEqual([discontinued, unavailable, missing]);
  });

  it("refuses a new order and writes nothing", async () => {
    const error = await orders()
      .createOrder(
        fixture.ownerId,
        orderFor("new-order", [available, fixture.legacyIds["AUDIO-001"]]),
      )
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect(error).toBeInstanceOf(ProductUnavailableError);
    expect((error as ProductUnavailableError).productIds).toEqual([
      fixture.legacyIds["AUDIO-001"],
    ]);
    expect(
      await client.order.count({ where: { referenceId: "new-order" } }),
    ).toBe(0);
  });

  it("still returns an order created before its products were discontinued", async () => {
    // A retried activity after the order row exists must not fail
    const existing = await orders().createOrder(
      fixture.ownerId,
      orderFor("legacy-order", [fixture.legacyIds["TECH-001"]]),
    );
    expect(existing.id).toBe(fixture.orderId);
  });

  const waitForCheckoutLock = async () => {
    await expect
      .poll(
        async () => {
          const { rows } = await pool.query(
            `SELECT EXISTS (
           SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
         ) AS waiting`,
          );
          return rows[0].waiting;
        },
        { timeout: 3000, interval: 20 },
      )
      .toBe(true);
  };

  it("waits for an invisible insert and closes it without help from the activity", async () => {
    const referenceId = "worker-lost-after-commit";
    let inserted!: () => void;
    const ready = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delayed = client.$extends({
      query: {
        order: {
          async create({ args, query }) {
            const row = await query(args);
            inserted();
            await hold;
            return row;
          },
        },
      },
    });
    const writer = new OrderRepositoryService(
      delayed as unknown as PrismaService,
    );
    const creating = writer.createOrder(
      fixture.ownerId,
      orderFor(referenceId, [available]),
      Date.now() + 5000,
    );
    await Promise.race([ready, creating]);
    const closing = orders().closeUnattachedOrder(
      fixture.ownerId,
      referenceId,
      "Failed",
    );
    try {
      await waitForCheckoutLock();
      expect(
        await client.order.findUnique({ where: { referenceId } }),
      ).toBeNull();
    } finally {
      release();
    }
    await creating;
    await expect(closing).resolves.toBe(true);
    expect(
      await client.order.findUnique({ where: { referenceId } }),
    ).toMatchObject({ status: "Failed" });
  });

  it("checks the deadline after waiting on cleanup and cannot insert a late order", async () => {
    const referenceId = "expired-setup";
    const lock = await pool.connect();
    await lock.query("BEGIN");
    await lock.query(
      "SELECT pg_advisory_xact_lock(hashtext('projectx:order'), hashtext($1))",
      [referenceId],
    );
    const result = orders()
      .createOrder(
        fixture.ownerId,
        orderFor(referenceId, [available]),
        Date.now() - 1,
      )
      .catch((error: unknown) => error);
    try {
      await waitForCheckoutLock();
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    expect(await result).toMatchObject({ message: "Payment setup expired" });
    expect(
      await client.order.findUnique({ where: { referenceId } }),
    ).toBeNull();
  });

  it("never closes an attached payment as a setup failure or an admin cancellation", async () => {
    const referenceId = "attached-before-cleanup";
    const order = await orders().createOrder(
      fixture.ownerId,
      orderFor(referenceId, [available]),
      Date.now() + 5000,
    );
    await client.payment.create({
      data: {
        orderId: order.id,
        amount: order.totalPrice,
        status: "Pending",
        transactionId: "test",
        provider: "Stripe",
      },
    });
    for (const status of ["Failed", "Cancelled"] as const) {
      await expect(
        orders().closeUnattachedOrder(fixture.ownerId, referenceId, status),
      ).resolves.toBe(false);
    }
    expect(
      await client.order.findUnique({ where: { referenceId } }),
    ).toMatchObject({ status: "Pending" });
  });

  it("creates an order with available products", async () => {
    const created = await orders().createOrder(
      fixture.ownerId,
      orderFor("fresh-order", [available]),
    );
    expect(created.referenceId).toBe("fresh-order");
  });
});

describe("search extensions", () => {
  it("are created by the migrations, not only by the docker init script", async () => {
    const rows = await query<{ extname: string }>(
      testUrl.toString(),
      `SELECT extname FROM pg_extension WHERE extname IN ('pg_trgm', 'unaccent', 'vector') ORDER BY extname`,
    );
    expect(rows.map((row) => row.extname)).toEqual([
      "pg_trgm",
      "unaccent",
      "vector",
    ]);
  });

  it("supports what vector search needs: halfvec, HNSW and iterative scans", async () => {
    const db = new Client({ connectionString: testUrl.toString() });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        "CREATE TEMP TABLE probe (id int, embedding halfvec(3)) ON COMMIT DROP",
      );
      await db.query(
        "CREATE INDEX ON probe USING hnsw (embedding halfvec_cosine_ops)",
      );
      await db.query(
        `INSERT INTO probe VALUES (1, '[1,0,0]'), (2, '[0,1,0]'), (3, '[0.9,0.1,0]')`,
      );
      // Iterative scans need pgvector >= 0.8.0
      await db.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
      const { rows } = await db.query<{ id: number }>(
        "SELECT id FROM probe ORDER BY embedding <=> '[1,0,0]' LIMIT 2",
      );
      expect(rows.map((row) => row.id)).toEqual([1, 3]);
      const trigram = await db.query<{ score: number }>(
        "SELECT similarity('drill', 'cordless drill') AS score",
      );
      expect(trigram.rows[0].score).toBeGreaterThan(0);
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  });
});
