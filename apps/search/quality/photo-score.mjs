// Use the same linear gains as measure.mjs. Empty positions contribute zero.
const dcg = (gains) =>
  gains.slice(0, 10).reduce((sum, gain, i) => sum + gain / Math.log2(i + 2), 0);

export function scorePhoto({ sku, related }, results) {
  const others = results.filter((id) => id !== sku);
  const gain = (id) => Number(related.includes(id));
  const ideal = related.map(() => 1);
  return {
    first: Number(results[0] === sku),
    ndcg:
      dcg(results.map((id) => (id === sku ? 3 : gain(id)))) /
      dcg([3, ...ideal]),
    alternatives: dcg(others.map(gain)) / dcg(ideal),
  };
}

export function summarize(photos, rows, catalog) {
  const known = new Map(catalog.map((p) => [p.sku, p.name]));
  const seen = new Set();
  const hashes = new Set();
  if (!photos.length || photos.length !== rows.length)
    throw new Error("Expected one observation per photo");
  const scores = photos.map((photo, i) => {
    const { sku, name, related, sha256 } = photo;
    const row = rows[i];
    if (
      !known.has(sku) ||
      known.get(sku) !== name ||
      seen.has(sku) ||
      hashes.has(sha256) ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      !Array.isArray(related) ||
      !related.length ||
      new Set(related).size !== related.length ||
      related.some((id) => !known.has(id) || id === sku)
    )
      throw new Error(`Invalid label for ${sku}`);
    seen.add(sku);
    hashes.add(sha256);
    const { results, ms } = row;
    if (
      row.sku !== sku ||
      !Number.isFinite(ms) ||
      ms < 0 ||
      !Array.isArray(results) ||
      results.length > 10 ||
      new Set(results).size !== results.length ||
      results.some((id) => !known.has(id))
    )
      throw new Error(`Invalid observation for ${sku}`);
    return scorePhoto(photo, results);
  });
  const mean = (key) =>
    scores.reduce((s, row) => s + row[key], 0) / scores.length;
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  const percentile = (p) => times[Math.ceil(times.length * p) - 1];
  return {
    count: rows.length,
    first: mean("first"),
    ndcg10: mean("ndcg"),
    alternatives10: mean("alternatives"),
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: times.at(-1),
  };
}
