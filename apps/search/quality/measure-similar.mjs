#!/usr/bin/env node
// Quality of similar products on a running search service.
//   node measure-similar.mjs <service url>
// similar.json has the products a shopper would call similar, by name. They
// were written before any ranking was seen. An empty list scores 0.
import { readFileSync } from "node:fs";

const TOP = 8;
const [service] = process.argv.slice(2);
if (!service) throw new Error("Pass the URL of a search service");
const labels = JSON.parse(
  readFileSync(new URL("similar.json", import.meta.url), "utf8"),
);

async function post(path, body) {
  const response = await fetch(new URL(`/search/products${path}`, service), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(answer)}`);
  return answer.products;
}
const dcg = (gains) =>
  gains.reduce((sum, gain, i) => sum + gain / Math.log2(i + 2), 0);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

const rows = [];
for (const { product, similar } of labels) {
  const source = (await post("", { q: product, limit: 48 })).find(
    ({ name }) => name === product,
  );
  if (!source) throw new Error(`Unknown product ${product}`);
  const names = (await post(`/${source.id}/similar`, { limit: TOP })).map(
    ({ name }) => name,
  );
  const gains = names.map((name) => Number(similar.includes(name)));
  rows.push({
    ndcg: dcg(gains) / dcg(similar.slice(0, TOP).map(() => 1)),
    first: gains[0] ?? 0,
    results: names.length,
  });
  console.log(`${product} → ${names.join("; ") || "-"}`);
}
console.log(
  `\n${rows.length} products: nDCG@${TOP} ${mean(rows.map((r) => r.ndcg)).toFixed(3)}, first is similar ${Math.round(100 * mean(rows.map((r) => r.first)))}%, results ${mean(rows.map((r) => r.results)).toFixed(1)}`,
);
