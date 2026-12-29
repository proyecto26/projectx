import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, normalized, topTen } from "./retrieval-score.mjs";

const fp32 = Array.from({ length: 10 }, (_, i) => String(i));
const labels = { relevant: ["0"], related: ["1"] };
const pair = { fp32, q4: fp32, labels };

test("cosine candidates exclude the source and retain manifest order for ties", () => {
  const candidates = new Map([
    ["self", [1, 0]],
    ["low", [0, 1]],
    ["a", [0.8, 0.6]],
    ["b", [0.8, -0.6]],
  ]);
  assert.deepEqual(topTen(candidates, [1, 0], "self"), ["a", "b", "low"]);
});

test("overlap uses all neighbors, relevance only labelled rows, and ranks matter", () => {
  const scored = compare([
    pair,
    { ...pair, labels: undefined, q4: fp32.map((id) => `x${id}`) },
  ]);
  assert.deepEqual(scored.overlap, { mean: 0.5, p10: 0 });
  assert.equal(scored.ndcg10.labelled, 1);
  assert.deepEqual(scored.ndcg10.paired95, [0, 0]);
  assert.equal(scored.pass, false);
  const swapped = compare([{ ...pair, q4: [...fp32].reverse() }]);
  assert.equal(swapped.overlap.mean, 1);
  assert.equal(swapped.ndcg10.fp32, 1);
  assert.ok(swapped.ndcg10.delta < -0.02);
  assert.equal(swapped.pass, false);
  assert.equal(compare([pair]).pass, true);
});

test("the low tail can fail despite high mean overlap", () => {
  const row = { ...pair, q4: [...fp32.slice(0, 6), "a", "b", "c", "d"] };
  const result = compare([...Array(9).fill(pair), row]);
  assert.ok(result.overlap.mean > 0.9);
  assert.equal(result.overlap.p10, 0.6);
  assert.equal(result.pass, false);
});

test("invalid inputs never produce a passing gate", () => {
  assert.throws(() => normalized([1]));
  assert.throws(() => normalized(new Float32Array(768)));
  assert.throws(() => normalized(new Float32Array(768).fill(Number.NaN)));
  assert.throws(() => compare([]));
  assert.throws(() => compare([{ ...pair, exclude: "1" }]));
  assert.throws(() => compare([{ ...pair, q4: Array(10).fill("x") }]));
  assert.throws(() => compare([{ ...pair, q4: fp32.slice(1) }]));
});

test("the inclusive overlap boundary passes without fractional accumulation drift", () => {
  const atCutoff = { ...pair, q4: [...fp32.slice(0, 9), "x"] };
  const result = compare(Array(500).fill(atCutoff));
  assert.equal(result.overlap.mean, 0.9);
  assert.equal(result.pass, true);
});

test("paired intervals preserve the pairing and are reproducible", () => {
  const change = [...fp32].reverse();
  const rows = [
    { ...pair, q4: change },
    { ...pair, fp32: change },
  ];
  const result = compare(rows);
  assert.equal(result.ndcg10.delta, 0);
  assert.ok(result.ndcg10.paired95[0] < 0 && result.ndcg10.paired95[1] > 0);
  assert.deepEqual(result, compare(rows));
});
