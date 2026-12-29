import { normalized } from "./retrieval-score.mjs";

// Both operands of the production cosine use halfvec(768).
export function photoVector(values) {
  normalized(values);
  return normalized(Float64Array.from(values, Math.f16round));
}

export function rankPhoto(catalog, query) {
  return [...catalog]
    .map(([id, vector]) => ({
      id,
      similarity: vector.reduce((sum, value, i) => sum + value * query[i], 0),
    }))
    .sort((a, b) => b.similarity - a.similarity);
}

export function measureMatches({ absent, known }, floor, strong = floor) {
  const top = (ranking) =>
    ranking.filter((hit) => hit.similarity >= floor).slice(0, 8);
  const unrelated = absent.map(top);
  return {
    floor,
    strong,
    unrelatedStrong: unrelated.filter((list) => list[0]?.similarity >= strong)
      .length,
    knownStrong: known.filter(
      ({ sku, ranking }) =>
        ranking[0]?.id === sku && ranking[0].similarity >= strong,
    ).length,
    unrelatedQueries: unrelated.filter((list) => list.length).length,
    unrelatedItems: unrelated.flat().length,
    knownFirst: known.filter(({ sku, ranking }) => top(ranking)[0]?.id === sku)
      .length,
    alternatives: known.filter(({ sku, related, ranking }) =>
      top(ranking.filter((hit) => hit.id !== sku)).some((hit) =>
        related.includes(hit.id),
      ),
    ).length,
  };
}

// Preserve all known top ones and at least 90% of baseline alternative hits.
// Ties favor more alternatives, then the lowest cutoff.
export function chooseFloor(dev) {
  // Use the first hundredth above all dev negatives for unqualified results.
  const strong =
    (Math.floor(
      Math.max(...dev.absent.map((list) => list[0].similarity)) * 100,
    ) +
      1) /
    100;
  const baseline = measureMatches(dev, 0.4, strong);
  let best = baseline;
  for (let i = 41; i <= 99; i++) {
    const next = measureMatches(dev, i / 100, strong);
    if (
      next.knownFirst < baseline.knownFirst ||
      next.alternatives < baseline.alternatives * 0.9
    )
      continue;
    if (
      next.unrelatedQueries < best.unrelatedQueries ||
      (next.unrelatedQueries === best.unrelatedQueries &&
        next.alternatives > best.alternatives)
    )
      best = next;
  }
  return best;
}
