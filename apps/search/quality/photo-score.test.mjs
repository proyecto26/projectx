import assert from "node:assert/strict";
import test from "node:test";
import { scorePhoto, summarize } from "./photo-score.mjs";

const photo = {
  sku: "a",
  name: "A",
  related: ["b", "c"],
  sha256: "a".repeat(64),
};
const catalog = ["a", "b", "c", "d"].map((sku) => ({
  sku,
  name: sku.toUpperCase(),
}));
const row = { sku: "a", ms: 10, results: ["a", "b", "c"] };

test("the exact image cannot inflate the alternative score", () => {
  assert.deepEqual(scorePhoto(photo, ["a", "b", "c"]), {
    first: 1,
    ndcg: 1,
    alternatives: 1,
  });
  assert.deepEqual(scorePhoto(photo, []), {
    first: 0,
    ndcg: 0,
    alternatives: 0,
  });
  const only = scorePhoto(photo, ["a"]);
  assert.equal(only.alternatives, 0);
  assert.equal(only.ndcg, 3 / (3 + 1 / Math.log2(3) + 0.5));
  assert.equal(scorePhoto(photo, ["b", "a", "c"]).alternatives, 1);
  assert.ok(scorePhoto(photo, ["d", "b", "c"]).alternatives < 1);
});
test("reject missing, repeated and foreign observations", () => {
  for (const rows of [
    [],
    [row, row],
    [{ ...row, sku: "b" }],
    [{ ...row, results: ["b", "b"] }],
    [{ ...row, results: ["missing"] }],
    [{ ...row, ms: Number.NaN }],
  ])
    assert.throws(() => summarize([photo], rows, catalog));
  for (const related of [[], ["a"], ["b", "b"], ["missing"]])
    assert.throws(() => summarize([{ ...photo, related }], [row], catalog));
});
test("nearest-rank percentiles include slow observations", () => {
  const second = {
    sku: "d",
    name: "D",
    related: ["a"],
    sha256: "d".repeat(64),
  };
  const report = summarize(
    [photo, second],
    [row, { sku: "d", results: [], ms: 999 }],
    catalog,
  );
  assert.equal(report.p50, 10);
  assert.equal(report.p95, 999);
  assert.equal(report.ndcg10, 0.5);
});
test("the recorded run matches the labels and catalog", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const report = summarize(
    JSON.parse(read("photos.json")),
    read("staging-photos.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    JSON.parse(read("../../../packages/db/prisma/catalog/catalog.json")),
  );
  assert.equal(report.count, 30);
  assert.equal(report.first, 1);
  assert.equal(report.ndcg10.toFixed(3), "0.913");
  assert.equal(report.alternatives10.toFixed(3), "0.620");
});
