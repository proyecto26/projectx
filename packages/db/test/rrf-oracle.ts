import type { Pool } from "pg";
import type { ProductSearchHit, ProductSearchOptions } from "../src/lib/search";

// Scan the whole catalog, rebuilding documents from raw fields. Only the
// PostgreSQL scoring primitives are shared with the indexed implementation.
export async function exactProducts(pool: Pool, options: ProductSearchOptions) {
  const { rows } = await pool.query<{
    id: number;
    category: string | null;
    price: number;
    license: string | null;
    colors: string[];
    fts: number | null;
    trigram: number;
    cosine: number | null;
    assetId: number;
    generation: number;
    storageKey: string;
  }>(
    `
    WITH documents AS (
      SELECT p.*, setweight(to_tsvector('product_search', p.name),'A') ||
        setweight(to_tsvector('product_search', coalesce(p.description,'')),'B') AS document,
        websearch_to_tsquery('product_search', $1) AS query
      FROM product p WHERE p.status = 'Available'
    )
    SELECT d.id, d.category, d.estimated_price::float8 AS price, d.license, a.colors,
      CASE WHEN document @@ query THEN ts_rank_cd(document, query)::float8 END AS fts,
      1 - ((d.name || ' ' || coalesce(d.description,'')) <->>> $1) AS trigram,
      a.id AS "assetId", a.ingest_generation AS generation, a.storage_key AS "storageKey",
      1 - (e.embedding <=> $2::halfvec(768)) AS cosine
    FROM documents d
    LEFT JOIN product_asset pa ON pa.product_id=d.id AND pa.role='thumbnail' AND pa.source_image_url=d.image_url
    LEFT JOIN asset a ON a.id=pa.asset_id AND a.deleted_at IS NULL
    LEFT JOIN asset_embedding e ON e.asset_id=a.id AND a.status='embedded'
      AND e.ingest_generation=a.ingest_generation AND e.profile_id=$3`,
    [
      options.text?.trim() || null,
      options.vector ? JSON.stringify(options.vector.embedding) : null,
      options.vector?.profileId ?? null,
    ],
  );
  const eligible = rows.filter(
    (row) =>
      (!options.categories?.length ||
        options.categories.some((c) => c === row.category)) &&
      row.price >= (options.minPrice ?? 0) &&
      row.price <= (options.maxPrice ?? Number.POSITIVE_INFINITY) &&
      (!options.licenses?.length ||
        options.licenses.some((l) => l === row.license)) &&
      (!options.colors?.length ||
        options.colors.some((c) => row.colors?.includes(c))),
  );
  const source = eligible.some((r) => r.fts !== null) ? "fts" : "trigram";
  const minTrigram = Math.max(
    Math.max(...eligible.map((r) => r.trigram)) / 2,
    options.vector ? 0.25 : 0,
  );
  const vectors = eligible
    .filter(
      (r) => r.cosine !== null && r.cosine >= (options.minSimilarity ?? -1),
    )
    .sort((a, b) => Number(b.cosine) - Number(a.cosine) || a.id - b.id);
  const words = eligible
    .filter((r) =>
      source === "fts"
        ? r.fts !== null
        : r.trigram > 0 && r.trigram >= minTrigram,
    )
    .sort((a, b) => Number(b[source]) - Number(a[source]) || a.id - b.id);

  function rank(cap: number) {
    const result: ProductSearchHit[] = [];
    const v = new Map(vectors.slice(0, cap).map((r, i) => [r.id, i + 1]));
    const l = new Map(words.slice(0, cap).map((r, i) => [r.id, i + 1]));
    for (const row of eligible) {
      const vectorRank = v.get(row.id) ?? null;
      const lexicalRank = l.get(row.id) ?? null;
      if (!vectorRank && !lexicalRank) continue;
      result.push({
        productId: row.id,
        vectorRank,
        lexicalRank,
        assetId: vectorRank ? row.assetId : null,
        generation: vectorRank ? row.generation : null,
        storageKey: vectorRank ? row.storageKey : null,
        similarity: vectorRank ? row.cosine : null,
        lexicalSource: lexicalRank ? source : null,
        lexicalScore: lexicalRank ? row[source] : null,
        score:
          (vectorRank ? 1 / (60 + vectorRank) : 0) +
          (lexicalRank ? 1 / (60 + lexicalRank) : 0),
      });
    }
    return result
      .sort((a, b) => b.score - a.score || a.productId - b.productId)
      .slice(0, options.limit ?? 200);
  }
  return { expected: rank(200), untruncated: rank(eligible.length) };
}
