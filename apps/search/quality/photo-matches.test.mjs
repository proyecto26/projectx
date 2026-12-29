import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chooseFloor,
  measureMatches,
  photoVector,
  rankPhoto,
} from "./photo-matches.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("absent queries have unique images outside the 117-product catalog", () => {
  const data = JSON.parse(read("photo-negatives.json"));
  const images = new Map(
    read("retrieval-sample.tsv")
      .trimEnd()
      .split("\n")
      .map((line) => line.split("\t")),
  );
  const pages = JSON.parse(read("product-pages.json"));
  const seen = new Set(
    [...images]
      .filter(([id]) => !id.startsWith("simready/"))
      .map(([, sha]) => sha),
  );
  assert.equal(seen.size, 117);
  for (const { simready, pages: links } of [data.dev, data.holdout]) {
    assert.equal(simready.length, 12);
    assert.equal(Object.keys(links).length, 2);
    for (const id of Object.keys(links))
      assert.equal(
        pages.filter((p) => p.url.endsWith(`_${id}/index.html`)).length,
        1,
      );
    for (const hash of [
      ...simready.map((id) => images.get(`simready/${id}`)),
      ...Object.values(links),
    ]) {
      assert.match(hash, /^[a-f0-9]{64}$/);
      assert.ok(!seen.has(hash));
      seen.add(hash);
    }
  }
});

test("take eight after removing self, keep ties at the floor and protect alternative hits", () => {
  const hit = (id, similarity) => ({ id, similarity });
  const known = [
    {
      sku: "self",
      related: ["alt"],
      ranking: [
        hit("self", 1),
        ...Array(7).fill(hit("other", 0.85)),
        hit("alt", 0.72),
      ],
    },
  ];
  const dev = { known, absent: [[hit("outside", 0.71)], [hit("other", 0.78)]] };
  assert.deepEqual(chooseFloor(dev), {
    floor: 0.72,
    strong: 0.79,
    knownStrong: 1,
    unrelatedStrong: 0,
    knownFirst: 1,
    alternatives: 1,
    unrelatedQueries: 1,
    unrelatedItems: 1,
  });
  assert.equal(measureMatches(dev, 0.73).alternatives, 0);
  assert.equal(measureMatches(dev, 0.4).unrelatedQueries, 2);
});

test("cosine uses normalized half precision and rejects malformed inputs", () => {
  const q = photoVector([1, ...Array(767).fill(0)]);
  const alt = photoVector([0.6, 0.8, ...Array(766).fill(0)]);
  assert.throws(() => photoVector([1]));
  const ranking = rankPhoto(
    new Map([
      ["alt", alt],
      ["self", q],
    ]),
    q,
  );
  assert.deepEqual(
    ranking.map((x) => x.id),
    ["self", "alt"],
  );
  assert.ok(Math.abs(ranking[1].similarity - 0.6) < 0.001);
});
