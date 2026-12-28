import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../prisma.service";
import { clampInt } from "./search-repository.service";

// ISO UTC strings survive Temporal serialization without losing a millisecond.
export type ThumbnailWindow = {
  watermark: string | null;
  upper: string;
  full: boolean;
};
export type ThumbnailCursor = { updatedAt: string; productId: number };
export type ThumbnailPage = {
  items: ThumbnailCursor[];
  next: ThumbnailCursor | null;
};

const watermarkKey = "reconcile:thumbnails";

@Injectable()
export class ThumbnailReconciliationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async openWindow(full = false): Promise<ThumbnailWindow> {
    const [row] = await this.prisma.$queryRaw<
      { watermark: string | null; upper: Date }[]
    >`
      SELECT (SELECT value->>'upper' FROM search_state WHERE key=${watermarkKey}) AS watermark,
             (now() AT TIME ZONE 'UTC')::timestamp(3) AS upper`;
    return { watermark: row.watermark, upper: row.upper.toISOString(), full };
  }

  /** Include due retries even for old or deleted products. A new edit bypasses
   * the previous edit's backoff. The upper bound stays fixed for the entire run. */
  async page(
    window: ThumbnailWindow,
    after: ThumbnailCursor | null = null,
    size = 100,
  ): Promise<ThumbnailPage> {
    const limit = clampInt(size, 1, 500, 100);
    const lower = window.full ? null : window.watermark;
    const cursor = after
      ? Prisma.sql`WHERE (stamp,id) > (${after.updatedAt}::timestamp(3),${after.productId})`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ id: number; stamp: Date }[]>`
      WITH pending AS (
        SELECT split_part(key, ':', 2)::int AS id,
          (value->>'updatedAt')::timestamp(3) AS revision,
          (value->>'due')::timestamp(3) AS due
        FROM search_state WHERE key ~ '^thumbnail:[0-9]+$'
      ), candidates AS (
        SELECT id, COALESCE(p.updated_at,r.revision) AS stamp
        FROM product p FULL JOIN pending r USING (id)
        WHERE (p.id IS NULL OR p.updated_at < ${window.upper}::timestamp(3))
          AND CASE WHEN r.id IS NOT NULL THEN
            p.id IS NULL OR p.updated_at <> r.revision OR r.due <= ${window.upper}::timestamp(3)
          ELSE ${lower}::timestamp(3) IS NULL OR p.updated_at >= ${lower}::timestamp(3) - interval '5 minutes'
          END
      )
      SELECT id,stamp FROM candidates ${cursor}
      ORDER BY stamp,id LIMIT ${limit + 1}`;
    const items = rows.slice(0, limit).map((row) => ({
      productId: row.id,
      updatedAt: row.stamp.toISOString(),
    }));
    return {
      items,
      next: rows.length > limit ? items[items.length - 1] : null,
    };
  }

  /** Read the latest URL in the activity. Never persist a URL in retry state. */
  async current(productId: number) {
    const rows = await this.prisma.$queryRaw<
      {
        imageUrl: string | null;
        linkedUrl: string | null;
        updatedAt: Date;
        assetId: number | null;
        generation: number | null;
        sha256: string | null;
      }[]
    >`
      SELECT p.image_url AS "imageUrl", pa.source_image_url AS "linkedUrl", p.updated_at AS "updatedAt",
        a.id AS "assetId", a.ingest_generation AS generation, a.sha256
      FROM product p LEFT JOIN product_asset pa ON pa.product_id=p.id AND pa.role='thumbnail'
      LEFT JOIN asset a ON a.id=pa.asset_id AND a.status='embedded' AND a.deleted_at IS NULL
        AND a.source='product' AND a.origin_url=p.image_url AND a.external_id=p.image_url
      WHERE p.id=${productId}`;
    return rows.length ? rows[0] : null;
  }

  /** One active scan. A replay after an acknowledgement loss must neither
   * count the same failure twice nor override a newer committed window. */
  async finishPage(
    window: ThumbnailWindow,
    page: ThumbnailPage,
    retryIds: readonly number[],
  ): Promise<void> {
    const ids = new Set(page.items.map((item) => item.productId));
    if (retryIds.some((id) => !ids.has(id)))
      throw new Error("Retry outside thumbnail page");
    const retries = new Set(retryIds);
    await this.prisma.$transaction(async (tx) => {
      // Serialize a late activity with the final checkpoint, including the first run.
      await tx.$executeRaw`INSERT INTO search_state(key,value) VALUES (${watermarkKey},'{}'::jsonb)
        ON CONFLICT (key) DO NOTHING`;
      const [state] = await tx.$queryRaw<{ upper: string | null }[]>`
        SELECT value->>'upper' AS upper FROM search_state WHERE key=${watermarkKey} FOR UPDATE`;
      if (
        state.upper !== window.watermark ||
        (state.upper && state.upper >= window.upper)
      )
        return;
      const clear = page.items
        .filter((item) => !retries.has(item.productId))
        .map((item) => `thumbnail:${item.productId}`);
      if (clear.length)
        await tx.$executeRaw`DELETE FROM search_state WHERE key = ANY(${clear}::text[])`;
      const failed = page.items.filter((item) => retries.has(item.productId));
      if (failed.length) {
        await tx.$executeRaw`
          WITH incoming AS (
            SELECT 'thumbnail:' || x."productId" AS key, x."updatedAt" AS revision
            FROM jsonb_to_recordset(${JSON.stringify(failed)}::jsonb) AS x("productId" int,"updatedAt" text)
          ), attempts AS (
            SELECT i.*, CASE WHEN s.value->>'updatedAt'=i.revision
              THEN (s.value->>'attempts')::int + 1 ELSE 1 END AS n
            FROM incoming i LEFT JOIN search_state s USING (key)
            WHERE s.value->>'window' IS DISTINCT FROM ${window.upper}
          )
          INSERT INTO search_state(key,value,updated_at)
          SELECT key, jsonb_build_object('updatedAt',revision,'window',${window.upper}::text,'attempts',n,
            'due', (now() AT TIME ZONE 'UTC')::timestamp(3) +
              make_interval(mins => LEAST(60,1 << LEAST(n-1,6)))), now() AT TIME ZONE 'UTC'
          FROM attempts
          ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`;
      }
      if (!page.next) {
        await tx.$executeRaw`UPDATE search_state SET value=jsonb_build_object('upper',${window.upper}::text),
          updated_at=now() AT TIME ZONE 'UTC' WHERE key=${watermarkKey}`;
      }
    });
  }
}
