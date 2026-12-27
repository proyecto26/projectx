import { Prisma } from "../../../generated/prisma/client";
import type { PrismaService } from "../prisma.service";
import type { SearchFilters } from "./search-repository.service";

/** statement_timeout of a search transaction */
export const SEARCH_STATEMENT_TIMEOUT = "5s";

/** Runs the queries of a search in one transaction with a bounded wait */
export function searchTransaction<T>(
  prisma: PrismaService,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        `SET LOCAL statement_timeout = '${SEARCH_STATEMENT_TIMEOUT}'`,
      );
      return work(tx);
    },
    { timeout: 6_000 },
  );
}

// All branches filter before ranking. A color requires a current thumbnail,
// but a lexical match does not require its embedding to be ready.
function eligible({
  categories,
  licenses,
  colors,
  minPrice,
  maxPrice,
  excludeProductId,
}: SearchFilters) {
  const predicates = [Prisma.sql`p.status = 'Available'`];
  if (excludeProductId !== undefined)
    predicates.push(Prisma.sql`p.id <> ${excludeProductId}`);
  if (categories?.length)
    predicates.push(Prisma.sql`p.category = ANY(${categories}::text[])`);
  if (licenses?.length)
    predicates.push(Prisma.sql`p.license = ANY(${licenses}::text[])`);
  if (minPrice !== undefined)
    predicates.push(Prisma.sql`p.estimated_price >= ${minPrice}::numeric`);
  if (maxPrice !== undefined)
    predicates.push(Prisma.sql`p.estimated_price <= ${maxPrice}::numeric`);
  if (colors?.length)
    predicates.push(Prisma.sql`EXISTS (
    SELECT 1 FROM product_asset link JOIN asset image ON image.id = link.asset_id
    WHERE link.product_id = p.id AND link.role = 'thumbnail'
      AND link.source_image_url = p.image_url AND image.deleted_at IS NULL
      AND image.colors && ${colors}::text[]
  )`);
  return Prisma.join(predicates, " AND ");
}

/** The link of a product to its current, searchable thumbnail */
const CURRENT_THUMBNAIL = Prisma.sql`
  pa.role = 'thumbnail' AND pa.source_image_url = p.image_url
  AND e.ingest_generation = a.ingest_generation
  AND a.status = 'embedded' AND a.deleted_at IS NULL`;

/** One row for an existing product, with null vectors until it is indexed */
export function productEmbeddings(productId: number, profileId: number) {
  return Prisma.sql`
    SELECT (
      SELECT e.embedding::text
      FROM product_asset pa
      JOIN asset a ON a.id = pa.asset_id
      JOIN asset_embedding e ON e.asset_id = a.id AND e.profile_id = ${profileId}
      WHERE pa.product_id = p.id AND ${CURRENT_THUMBNAIL}
    ) AS image, (
      SELECT t.embedding::text FROM product_text_embedding t
      WHERE t.product_id = p.id AND t.profile_id = ${profileId}
    ) AS text
    FROM product p WHERE p.id = ${productId}`;
}

/** embed-text takes at most 2048 bytes, and a character has up to four */
const EMBEDDED_TEXT_CHARS = 500;
/** What is embedded of a product `p` */
export const EMBEDDED_TEXT = Prisma.sql`
  left(concat_ws('. ', p.name, p.category, p.description), ${EMBEDDED_TEXT_CHARS}::int)`;

/** Products whose text was never embedded in a profile, or changed since */
export function pendingTexts(
  profileId: number,
  afterId: number,
  limit: number,
) {
  return Prisma.sql`
    SELECT p.id AS "productId", source.text, md5(source.text) AS "textHash"
    FROM product p
    CROSS JOIN LATERAL (SELECT ${EMBEDDED_TEXT} AS text) source
    LEFT JOIN product_text_embedding t ON t.product_id = p.id AND t.profile_id = ${profileId}
    WHERE p.id > ${afterId} AND source.text ~ '[^[:space:]]'
      AND t.text_hash IS DISTINCT FROM md5(source.text)
    ORDER BY p.id LIMIT ${limit}`;
}

/**
 * uq_product_asset_thumbnail and (asset_id, profile_id) give at most one score
 * per product. With `text`, the score is the mean likeness of image and text.
 */
export function vectorProducts(
  vector: string,
  profileId: number,
  filters: SearchFilters,
  limit: number,
  text?: string,
) {
  const imageLikeness = Prisma.sql`1 - (e.embedding <=> ${vector}::halfvec(768))`;
  return Prisma.sql`
    SELECT * FROM (
      SELECT p.id AS "productId", a.id AS "assetId", e.ingest_generation AS generation,
             a.storage_key AS "storageKey",
             ${text ? Prisma.sql`(${imageLikeness} + 1 - (t.embedding <=> ${text}::halfvec(768))) / 2` : imageLikeness} AS similarity
      FROM product p
      JOIN product_asset pa ON pa.product_id = p.id
      JOIN asset a ON a.id = pa.asset_id
      JOIN asset_embedding e ON e.asset_id = a.id AND e.profile_id = ${profileId}
      ${text ? Prisma.sql`JOIN product_text_embedding t ON t.product_id = p.id AND t.profile_id = ${profileId}` : Prisma.empty}
      WHERE ${eligible(filters)} AND ${CURRENT_THUMBNAIL}
    ) candidates
    WHERE similarity >= ${filters.minSimilarity ?? -1}
    ORDER BY similarity DESC, "productId"
    LIMIT ${limit}`;
}

/** Weaker matches than this share of the best one are noise */
const TRIGRAM_CUTOFF = 0.5;
/**
 * RRF gives a weak guess the same say as a good vector match, so with vectors
 * only close spellings count. Alone, a weak guess is better than nothing.
 */
const TRIGRAM_FLOOR_WITH_VECTORS = 0.25;

/**
 * Scores a product by the words that look most like the query, so a long
 * description doesn't hide them.
 */
export function trigramProducts(
  text: string,
  filters: SearchFilters,
  limit: number,
  fallback = false,
  floor = 0,
) {
  // Keep the KNN ordering inside the cutoff. Resolve ties at the boundary by id.
  return Prisma.sql`
    SELECT "productId", trigram FROM (
      SELECT "productId", 1 - distance AS trigram, 1 - min(distance) OVER () AS best FROM (
        SELECT p.id AS "productId", p.search_text <->>> ${text} AS distance
        FROM product p
        WHERE ${eligible(filters)}
          ${fallback ? Prisma.sql`AND NOT EXISTS (SELECT FROM fts) AND (p.search_text <->>> ${text}) < 1` : Prisma.empty}
        ORDER BY distance FETCH FIRST ${limit} ROWS WITH TIES
      ) nearest
    ) scored WHERE trigram >= GREATEST(best * ${TRIGRAM_CUTOFF}::float8, ${floor}::float8)
    ORDER BY trigram DESC, "productId" LIMIT ${limit}`;
}

function lexicalProducts(text: string, filters: SearchFilters, floor: number) {
  return Prisma.sql`
    WITH fts AS (
      SELECT p.id AS "productId", ts_rank_cd(p.search_document, q.query) AS relevance
      FROM product p
      CROSS JOIN websearch_to_tsquery('product_search', ${text}) AS q(query)
      WHERE ${eligible(filters)} AND p.search_document @@ q.query
      ORDER BY relevance DESC, p.id LIMIT 200
    )
    SELECT "productId", relevance, 'fts' AS source FROM fts
    UNION ALL
    SELECT "productId", trigram, 'trigram' FROM (${trigramProducts(text, filters, 200, true, floor)}) fallback`;
}

export function fusedProducts(
  text: string | undefined,
  vector: Prisma.Sql | undefined,
  filters: SearchFilters,
  limit: number,
) {
  const emptyVector = Prisma.sql`SELECT NULL::int AS "productId", NULL::int AS "assetId",
    NULL::int AS generation, NULL::text AS "storageKey", NULL::float8 AS similarity WHERE false`;
  const emptyText = Prisma.sql`SELECT NULL::int AS "productId", NULL::real AS relevance, NULL::text AS source WHERE false`;
  return Prisma.sql`
    WITH vectors AS (
      SELECT *, (row_number() OVER (ORDER BY similarity DESC, "productId"))::int AS "vectorRank"
      FROM (${vector ?? emptyVector}) candidates
    ), lexical AS (
      SELECT *, (row_number() OVER (ORDER BY relevance DESC, "productId"))::int AS "lexicalRank"
      FROM (${text ? lexicalProducts(text, filters, vector ? TRIGRAM_FLOOR_WITH_VECTORS : 0) : emptyText}) candidates
    )
    SELECT "productId", "assetId", generation, "storageKey", similarity,
           relevance AS "lexicalScore", source AS "lexicalSource", "vectorRank", "lexicalRank",
           COALESCE(1::float8 / (60 + "vectorRank"), 0) +
           COALESCE(1::float8 / (60 + "lexicalRank"), 0) AS score
    FROM vectors FULL JOIN lexical USING ("productId")
    ORDER BY score DESC, "productId" LIMIT ${limit}`;
}
