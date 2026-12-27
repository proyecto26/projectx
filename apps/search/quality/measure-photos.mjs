// Run from the repo root. See VISUAL_SEARCH.md for the asset manifest.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const [service, bucket, manifest] = process.argv.slice(2);
if (!service || !bucket || !manifest)
  throw new Error("Pass the search URL, bucket URL and asset manifest path");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const assets = read(manifest);
const photos = read("apps/search/quality/photos.json");
const catalog = read("packages/db/prisma/catalog/catalog.json");
if (catalog.some(({ sku }) => !Object.hasOwn(assets, sku)))
  throw new Error("The asset manifest does not cover the catalog");
for (const { sku, sha256 } of photos) {
  const key = assets[sku];
  if (!/^assets\/[\w.-]+$/.test(key)) throw new Error("Invalid asset key");
  const source = await fetch(new URL(key, bucket.replace(/\/?$/, "/")), {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!source.ok) throw new Error(`Asset ${sku}: ${source.status}`);
  const photo = await source.blob();
  if (
    createHash("sha256")
      .update(await photo.bytes())
      .digest("hex") !== sha256
  )
    throw new Error(`Photo changed for ${sku}`);
  const form = new FormData();
  form.append("image", photo, "photo");
  form.append("options", JSON.stringify({ limit: 10 }));
  const started = performance.now();
  const response = await fetch(new URL("/search/products/image", service), {
    method: "POST",
    body: form,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`Search ${sku}: ${response.status}`);
  const answer = await response.json();
  const ms = performance.now() - started;
  if (
    answer.mode !== "vector" ||
    answer.degraded ||
    answer.partial ||
    answer.removedSinceSearch
  )
    throw new Error(`Incomplete photo ranking for ${sku}`);
  console.log(
    JSON.stringify({ sku, ms, results: answer.products.map((p) => p.sku) }),
  );
}
