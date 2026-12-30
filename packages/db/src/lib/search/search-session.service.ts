import { Inject, Injectable } from "@nestjs/common";
import { ProductDto } from "@projectx/models";
import { plainToInstance } from "class-transformer";

import type { SearchMode } from "../../../generated/prisma/client";
import { PrismaService } from "../prisma.service";
import { searchTransaction } from "./product-search";
import type { ProductSearchHit } from "./search-repository.service";

/** How long the pages of a search can be requested */
export const SEARCH_SESSION_TTL = "15 minutes";
/** Expired sessions deleted by each insert, which keeps up without a schedule */
const CLEANUP_BATCH = 100;

export type SearchSessionInput = {
  mode: SearchMode;
  profileId: number | null;
  /** sha256 of the query and its filters */
  queryHash: string;
  results: readonly ProductSearchHit[];
  partial: boolean;
};

export type SearchSession = Pick<
  SearchSessionInput,
  "mode" | "results" | "partial"
>;

/** Ranked lists kept while a search is paged (docs/ai/search/VISUAL_SEARCH.md) */
@Injectable()
export class SearchSessionService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async create(session: SearchSessionInput): Promise<string> {
    const [row] = await searchTransaction(
      this.prisma,
      (tx) => tx.$queryRaw<[{ id: string }]>`
        WITH expired AS (
          DELETE FROM search_session WHERE id IN (
            SELECT id FROM search_session
            WHERE expires_at <= now() AT TIME ZONE 'UTC'
            ORDER BY expires_at LIMIT ${CLEANUP_BATCH} FOR UPDATE SKIP LOCKED
          )
        )
        INSERT INTO search_session (profile_id, mode, query_hash, results, partial, created_at, expires_at)
        VALUES (${session.profileId}, ${session.mode}::search_mode, ${session.queryHash},
          ${JSON.stringify(session.results)}::jsonb, ${session.partial},
          now() AT TIME ZONE 'UTC',
          now() AT TIME ZONE 'UTC' + ${SEARCH_SESSION_TTL}::interval)
        RETURNING id::text`,
    );
    return row.id;
  }

  /** Null once it expired, whether or not the row is still there */
  async find(id: string): Promise<SearchSessionInput | null> {
    const [row] = await searchTransaction(
      this.prisma,
      (tx) => tx.$queryRaw<SearchSessionInput[]>`
        SELECT mode::text AS mode, results, partial, profile_id AS "profileId", query_hash AS "queryHash"
        FROM search_session
        WHERE id = ${id}::uuid AND expires_at > now() AT TIME ZONE 'UTC'`,
    );
    return row ?? null;
  }

  /** Reorder the session's bounded set before paging. Keep the original hit and
   * its thumbnail identity together so every page still revalidates both. */
  async byPrice(hits: readonly ProductSearchHit[], direction: "asc" | "desc") {
    const byId = new Map(hits.map((hit) => [hit.productId, hit]));
    const rows = await searchTransaction(this.prisma, (tx) =>
      tx.product.findMany({
        where: { id: { in: [...byId.keys()] } },
        select: { id: true },
        orderBy: [{ estimatedPrice: direction }, { id: "asc" }],
      }),
    );
    return rows.flatMap(({ id }) => byId.get(id) ?? []);
  }

  /**
   * The current rows of ranked products, in ranking order. Drops products that
   * are no longer available and, for a thumbnail that was scored, products
   * showing another image or whose asset was replaced or deleted since.
   */
  async currentProducts(
    hits: readonly ProductSearchHit[],
  ): Promise<{ hit: ProductSearchHit; product: ProductDto }[]> {
    if (!hits.length) return [];
    const scoredIds = hits.flatMap(({ assetId }) => assetId ?? []);
    const { rows, links } = await searchTransaction(
      this.prisma,
      async (tx) => ({
        rows: await tx.product.findMany({
          where: {
            id: { in: hits.map((hit) => hit.productId) },
            status: "Available",
          },
        }),
        // A lexical page must not wait for the tables of the indexer
        links: scoredIds.length
          ? await tx.productAsset.findMany({
              where: {
                role: "thumbnail",
                assetId: { in: scoredIds },
                asset: { status: "embedded", deletedAt: null },
              },
              select: {
                productId: true,
                assetId: true,
                sourceImageUrl: true,
                asset: { select: { ingestGeneration: true } },
              },
            })
          : [],
      }),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return hits.flatMap((hit) => {
      const row = byId.get(hit.productId);
      if (!row) return [];
      const scored =
        hit.assetId === null ||
        links.some(
          (link) =>
            link.productId === row.id &&
            link.assetId === hit.assetId &&
            link.sourceImageUrl === row.imageUrl &&
            link.asset.ingestGeneration === hit.generation,
        );
      if (!scored) return [];
      const product = plainToInstance(ProductDto, row, {
        excludeExtraneousValues: true,
        enableImplicitConversion: true,
      });
      return [{ hit, product }];
    });
  }
}
