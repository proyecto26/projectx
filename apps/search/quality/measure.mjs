#!/usr/bin/env node
// Search quality of running search services, per query type.
//   node measure.mjs [--split dev|heldout] [--runs 5] [--details] <service url...>
// Pass one service with SEARCH_SEMANTIC_ENABLED and one without to compare
// hybrid with lexical search. Read the "Search quality" section of
// docs/ai/search/VISUAL_SEARCH.md before using the held-out queries.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const TOP = 10;
const { values: options, positionals: services } = parseArgs({
  allowPositionals: true,
  options: {
    split: { type: "string", default: "dev" },
    runs: { type: "string", default: "5" },
    details: { type: "boolean", default: false },
  },
});
const runs = Number(options.runs);
if (!services.length || !(runs >= 1))
  throw new Error("Pass the URL of at least one search service, and --runs");

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const catalog = new Set(
  readJson("../../../packages/db/prisma/catalog/catalog.json").map(
    ({ sku }) => sku,
  ),
);
const queries = readJson("queries.json").filter(
  ({ split }) => split === options.split,
);
if (!queries.length) throw new Error(`No queries in split ${options.split}`);
for (const { q, relevant, related = [] } of queries)
  for (const sku of [...relevant, ...related])
    if (!catalog.has(sku)) throw new Error(`"${q}" names unknown ${sku}`);

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const percentile = (values, p) =>
  values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const dcg = (gains) =>
  gains.reduce((sum, gain, i) => sum + gain / Math.log2(i + 2), 0);

async function search(service, q) {
  const started = performance.now();
  const response = await fetch(new URL("/search/products", service), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ q, limit: TOP }),
  });
  const body = await response.json();
  const ms = performance.now() - started;
  if (!response.ok) throw new Error(`"${q}": ${JSON.stringify(body)}`);
  // A lexical answer of a hybrid service would mix the two measurements
  if (body.degraded) throw new Error(`"${q}" was answered without a vector`);
  return { ...body, ms };
}

function judge({ q, type, relevant, related = [] }, answer) {
  const skus = answer.products.map(({ sku }) => sku);
  const gain = (sku) =>
    relevant.includes(sku) ? 3 : related.includes(sku) ? 1 : 0;
  const ideal = [...relevant, ...related].map(gain).slice(0, TOP);
  return {
    q,
    type,
    results: answer.totalEstimate,
    recall:
      skus.filter((sku) => relevant.includes(sku)).length /
      Math.min(relevant.length, TOP),
    ndcg: dcg(skus.map(gain)) / dcg(ideal),
    top: answer.products.slice(0, 3).map(({ name }) => name),
  };
}

for (const service of services) {
  await search(service, queries[0].q);
  const modes = new Set();
  const judged = [];
  const latency = [];
  for (let run = 0; run < runs; run++)
    for (const query of queries) {
      const answer = await search(service, query.q);
      modes.add(answer.mode);
      latency.push({ type: query.type, ms: answer.ms });
      if (run === 0) judged.push(judge(query, answer));
    }

  console.log(
    `\n${[...modes].join(", ")}, ${options.split}: ${queries.length} queries, ${runs} runs\n`,
  );
  console.log(
    "| Type | Queries | recall@10 | nDCG@10 | False results | Results | p50 ms | p95 ms |",
  );
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  const row = (name, belongs) => {
    const rows = judged.filter(belongs);
    const times = latency.filter(belongs).map(({ ms }) => ms);
    const withResults = rows.filter(({ results }) => results > 0).length;
    const quality =
      name === "nomatch"
        ? ["-", "-", `${Math.round((100 * withResults) / rows.length)}%`]
        : [
            mean(rows.map(({ recall }) => recall)).toFixed(3),
            mean(rows.map(({ ndcg }) => ndcg)).toFixed(3),
            "-",
          ];
    console.log(
      `| ${[
        name,
        rows.length,
        ...quality,
        mean(rows.map(({ results }) => results)).toFixed(1),
        percentile(times, 0.5).toFixed(0),
        percentile(times, 0.95).toFixed(0),
      ].join(" | ")} |`,
    );
  };
  for (const type of new Set(queries.map((query) => query.type)))
    row(type, (item) => item.type === type);
  row("all with a match", ({ type }) => type !== "nomatch");

  if (options.details)
    for (const { q, type, recall, ndcg, results, top } of judged)
      console.log(
        [type, q, recall.toFixed(2), ndcg.toFixed(2), results, top.join("; ")]
          .join(" | ")
          .replaceAll("NaN", "-"),
      );
}
