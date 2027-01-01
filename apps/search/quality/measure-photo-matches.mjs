import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chooseFloor,
  measureMatches,
  photoVector,
  rankPhoto,
} from "./photo-matches.mjs";

const [split, dir, cutoff, strongCutoff] = process.argv.slice(2);
const floor = Number(cutoff);
const strong = Number(strongCutoff);
if (
  !dir ||
  !(split === "dev"
    ? cutoff === undefined
    : split === "holdout" && floor >= 0.4 && floor <= strong && strong <= 1)
)
  throw new Error(
    "Usage: node measure-photo-matches.mjs dev <retrieval-cache> OR holdout <retrieval-cache> <frozen floor> <strong floor>",
  );

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const json = (file) => JSON.parse(read(file));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const sample = read("retrieval-sample.tsv");
const lock = json("../../../packages/embeddings/models.lock.json");
const metadata = JSON.parse(
  readFileSync(join(dir, "q4", "profile.json"), "utf8"),
);
if (
  metadata.sample !== hash(sample) ||
  metadata.lock !== hash(JSON.stringify(lock)) ||
  metadata.profile.dtype !== "q4"
)
  throw new Error(
    "Use the q4 cache created by measure-retrieval.mjs with this sample and lock",
  );
const images = new Map(
  sample
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t")),
);
function vector(id) {
  const sha = images.get(id);
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("Unknown fixture");
  const bytes = readFileSync(join(dir, "q4", sha));
  if (bytes.length !== 768 * 4) throw new Error("Invalid vector length");
  return photoVector(new Float32Array(bytes.buffer, bytes.byteOffset, 768));
}
const catalog = new Map(
  json("../../../packages/db/prisma/catalog/catalog.json").map(({ sku }) => [
    sku,
    vector(sku),
  ]),
);
if (catalog.size !== 117) throw new Error("Recalibrate after a catalog change");
const known = json("photos.json")
  .filter((_, i) => i % 2 === Number(split === "holdout"))
  .map(({ sku, sha256, related }) => {
    if (images.get(sku) !== sha256 || !catalog.has(sku))
      throw new Error("Unknown positive");
    return { sku, related, ranking: rankPhoto(catalog, catalog.get(sku)) };
  });
const negatives = json("photo-negatives.json")[split];
const absent = negatives.simready.map((name) =>
  rankPhoto(catalog, vector(`simready/${name}`)),
);

// Exercise the same page reader as link search. A changed page is a fixture
// failure, never evidence of improved rejection.
const { createProductPageImageReader } = await import(
  "../dist/app/products/product-page-image.js"
);
const { TransformersEmbedder } = await import("@projectx/embeddings");
const hosts = ["books.toscrape.com"];
const readPage = createProductPageImageReader({
  pageHosts: hosts,
  imageHosts: hosts,
  pauseMs: 2000,
});
const model = new TransformersEmbedder({
  cacheDir: process.env.MODEL_CACHE_DIR,
  lock,
  threads: 1,
  dtype: "q4",
  verifyHashes: true,
  mode: "full",
});
await model.ready();
if (JSON.stringify(model.profile()) !== JSON.stringify(metadata.profile))
  throw new Error("Different embedding profiles");
const pages = json("product-pages.json");
for (const [id, sha] of Object.entries(negatives.pages)) {
  const { url, imageUrl } = pages.find((page) =>
    page.url.endsWith(`_${id}/index.html`),
  );
  const { buffer, selectedUrl } = await readPage(
    url,
    AbortSignal.timeout(35000),
  );
  if (selectedUrl !== imageUrl || hash(buffer) !== sha)
    throw new Error("Changed page fixture");
  const [v] = await model.embedImages([{ bytes: buffer }]);
  absent.push(rankPhoto(catalog, photoVector(v)));
}
const cases = { absent, known };
const baseline = measureMatches(cases, 0.4);
const proposed =
  split === "dev" ? chooseFloor(cases) : measureMatches(cases, floor, strong);
console.log(
  JSON.stringify(
    { split, absent: absent.length, known: known.length, baseline, proposed },
    null,
    2,
  ),
);
