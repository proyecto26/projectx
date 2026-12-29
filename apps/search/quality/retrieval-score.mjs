// Offline exact search. Ties retain the same frozen manifest order for both models.
const K = 10;
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const percentile = (sorted, p) => sorted[Math.ceil(sorted.length * p) - 1];

export function normalized(vector) {
  if (vector.length !== 768 || !vector.every(Number.isFinite))
    throw new Error("Expected 768 finite components");
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  if (Math.abs(norm - 1) > 0.001) throw new Error("Expected a unit vector");
  return Float64Array.from(vector, (x) => x / norm);
}

export function topTen(candidates, query, exclude) {
  const scores = [];
  for (const [id, vector] of candidates) {
    if (id === exclude) continue;
    let value = 0;
    for (let i = 0; i < query.length; i++) value += query[i] * vector[i];
    scores.push({ id, value });
  }
  return scores
    .sort((a, b) => b.value - a.value)
    .slice(0, K)
    .map((x) => x.id);
}

function ndcg(ids, { relevant, related = [] }) {
  const gain = (id) =>
    relevant.includes(id) ? 3 : related.includes(id) ? 1 : 0;
  const dcg = (list) =>
    list
      .slice(0, K)
      .reduce((sum, id, i) => sum + gain(id) / Math.log2(i + 2), 0);
  const ideal = dcg([...relevant, ...related]);
  if (!ideal) throw new Error("A scored query needs at least one label");
  return dcg(ids) / ideal;
}

// Resample the *paired differences*, not two independent sets of query scores.
function interval(deltas) {
  let seed = 20261116;
  const means = [];
  for (let b = 0; b < 10000; b++) {
    let sum = 0;
    for (let i = 0; i < deltas.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      sum += deltas[Math.floor((seed / 2 ** 32) * deltas.length)];
    }
    means.push(sum / deltas.length);
  }
  means.sort((a, b) => a - b);
  return [percentile(means, 0.025), percentile(means, 0.975)];
}

export function compare(rows) {
  const overlap = [];
  const q4Scores = [];
  const fp32Scores = [];
  for (const { q4, fp32, labels, exclude } of rows) {
    for (const ids of [q4, fp32]) {
      if (ids.length !== K || new Set(ids).size !== K || ids.includes(exclude))
        throw new Error("Expected ten distinct neighbors excluding the query");
    }
    overlap.push(q4.filter((id) => fp32.includes(id)).length);
    if (labels) {
      q4Scores.push(ndcg(q4, labels));
      fp32Scores.push(ndcg(fp32, labels));
    }
  }
  if (!q4Scores.length) throw new Error("Missing relevance labels");
  const deltas = q4Scores.map((score, i) => score - fp32Scores[i]);
  const average = mean(overlap) / K;
  const p10 =
    percentile(
      overlap.sort((a, b) => a - b),
      0.1,
    ) / K;
  const delta = mean(deltas);
  return {
    queries: rows.length,
    overlap: { mean: average, p10 },
    ndcg10: {
      labelled: deltas.length,
      q4: mean(q4Scores),
      fp32: mean(fp32Scores),
      delta,
      paired95: interval(deltas),
    },
    pass: average >= 0.9 && p10 >= 0.7 && Math.abs(delta) <= 0.02,
  };
}
