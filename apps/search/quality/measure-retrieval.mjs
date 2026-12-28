// Local only. Run once per dtype, then compare. See VISUAL_SEARCH.md.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { compare, normalized, topTen } from "./retrieval-score.mjs";

const [mode, dir] = process.argv.slice(2);
if (!dir || !["q4", "fp32", "report"].includes(mode))
  throw new Error(
    "Usage: node measure-retrieval.mjs q4|fp32|report <private working directory>",
  );

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const json = (path) => JSON.parse(read(path));
const hash = (input) => createHash("sha256").update(input).digest("hex");
const catalog = json("../../../packages/db/prisma/catalog/catalog.json");
const sources = new Map(catalog.map((p) => [p.sku, p.imageUrl]));
const photos = json("photos.json");
const queries = json("queries.json").filter((q) => q.split === "dev");
const sample = read("retrieval-sample.tsv");
const extraRoot =
  "https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/";
const images = new Map();
for (const line of sample.trimEnd().split("\n")) {
  const [id, sha, rest] = line.split("\t");
  const name = /^simready\/([\w-]+)$/.exec(id)?.[1];
  const url = name ? `${extraRoot}${name}.webp` : sources.get(id);
  if (
    rest !== undefined ||
    !url?.startsWith("https://huggingface.co/datasets/") ||
    !/^[a-f0-9]{64}$/.test(sha) ||
    images.has(id)
  )
    throw new Error(`Invalid sample row for ${id}`);
  images.set(id, { sha, url });
}
if (
  images.size !== 500 ||
  new Set([...images.values()].map((x) => x.sha)).size !== 500 ||
  catalog.some((p) => !images.has(p.sku))
)
  throw new Error("Expected 500 unique images including the whole catalog");
const photoLabels = new Map();
for (const { sku, sha256, related } of photos) {
  if (
    !sources.has(sku) ||
    images.get(sku)?.sha !== sha256 ||
    photoLabels.has(sku) ||
    related.includes(sku)
  )
    throw new Error(`Invalid photo label ${sku}`);
  if (!related.length) throw new Error("Expected at least one alternative");
  photoLabels.set(sku, { relevant: [], related });
}
if (
  photoLabels.size !== 30 ||
  queries.length !== 110 ||
  queries.filter((q) => q.relevant.length).length !== 94 ||
  queries.some((q) => !q.relevant.length && q.related?.length) ||
  new Set(queries.map((x) => x.q)).size !== queries.length
)
  throw new Error("Expected the fixed photo and positive dev queries");
for (const { relevant, related = [] } of [
  ...queries,
  ...photoLabels.values(),
]) {
  const ids = [...relevant, ...related];
  if (new Set(ids).size !== ids.length || ids.some((id) => !sources.has(id)))
    throw new Error("Invalid relevance labels");
}

const locks = {
  q4: json("../../../packages/embeddings/models.lock.json"),
  fp32: json("../../../packages/embeddings/models.reference.lock.json"),
};
const file = (type, key) => join(dir, type, key);
const textKey = (q) => `q-${hash(q)}`;
function vector(type, key) {
  const bytes = readFileSync(file(type, key));
  if (bytes.length !== 768 * 4) throw new Error("Invalid vector length");
  return normalized(new Float32Array(bytes.buffer, bytes.byteOffset, 768));
}

async function embed(dtype) {
  const cacheDir = process.env.MODEL_CACHE_DIR;
  if (!cacheDir)
    throw new Error("Set MODEL_CACHE_DIR to the verified local model cache");
  const { TransformersEmbedder } = await import("@projectx/embeddings");
  const options = {
    cacheDir,
    lock: locks[dtype],
    dtype,
    threads: 2,
    verifyHashes: true,
  };
  const full = new TransformersEmbedder({ ...options, mode: "full" });
  await full.ready();
  const profile = full.profile();
  const metadata = JSON.stringify({
    profile,
    lock: hash(JSON.stringify(locks[dtype])),
    sample: hash(sample),
  });
  mkdirSync(join(dir, dtype), { recursive: true });
  const provenance = file(dtype, "profile.json");
  if (existsSync(provenance)) {
    if (readFileSync(provenance, "utf8") !== metadata)
      throw new Error(
        "Use a clean directory for a different profile or sample",
      );
  } else {
    if (readdirSync(join(dir, dtype)).length)
      throw new Error("Missing cache provenance");
    writeFileSync(provenance, metadata, { flag: "wx" });
  }
  const save = (key, v) => {
    normalized(v);
    const path = file(dtype, key);
    writeFileSync(
      `${path}.tmp`,
      Buffer.from(v.buffer, v.byteOffset, v.byteLength),
    );
    renameSync(`${path}.tmp`, path);
  };
  for (const [id, { sha, url }] of images) {
    if (existsSync(file(dtype, sha))) {
      vector(dtype, sha);
      continue;
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok)
      throw new Error(`Could not load ${id} (${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== sha) throw new Error(`Image changed for ${id}`);
    const [v] = await full.embedImages([{ bytes }]);
    save(sha, v);
  }
  const text = new TransformersEmbedder({ ...options, mode: "text" });
  await text.ready();
  for (const { q } of queries) {
    if (existsSync(file(dtype, textKey(q)))) {
      vector(dtype, textKey(q));
      continue;
    }
    const [v] = await text.embedQueries([q]);
    save(textKey(q), v);
  }
}

function ranks(dtype) {
  const {
    profile,
    lock,
    sample: sampleHash,
  } = JSON.parse(readFileSync(file(dtype, "profile.json"), "utf8"));
  if (
    profile.dtype !== dtype ||
    profile.model !== locks[dtype].model ||
    profile.modelRevision !== locks[dtype].revision ||
    profile.imageTokenBudget !== 280 ||
    profile.dims !== 768 ||
    lock !== hash(JSON.stringify(locks[dtype])) ||
    sampleHash !== hash(sample)
  )
    throw new Error("Profile or sample mismatch");
  const vectors = new Map();
  for (const [id, { sha }] of images) vectors.set(id, vector(dtype, sha));
  return {
    profile,
    image: [...vectors].map(([id, v]) => topTen(vectors, v, id)),
    text: queries.map(({ q }) => topTen(vectors, vector(dtype, textKey(q)))),
  };
}
if (mode === "report") {
  const q4 = ranks("q4");
  const fp32 = ranks("fp32");
  if (
    JSON.stringify({ ...q4.profile, dtype: null }) !==
    JSON.stringify({ ...fp32.profile, dtype: null })
  )
    throw new Error("Different embedding profiles");
  const image = compare(
    [...images.keys()].map((id, i) => ({
      exclude: id,
      labels: photoLabels.get(id),
      q4: q4.image[i],
      fp32: fp32.image[i],
    })),
  );
  const dev = queries.map((labels, i) => ({
    labels: labels.relevant.length ? labels : undefined,
    q4: q4.text[i],
    fp32: fp32.text[i],
  }));
  // Only positive dev queries enter the predeclared gate. Report the
  // sensitivity to the other 16 dev queries without changing the decision.
  const text = compare(dev.filter((row) => row.labels));
  const allDevOverlap = compare(dev).overlap;
  const pass = image.pass && text.pass;
  console.log(
    JSON.stringify(
      {
        sample: hash(sample),
        photoLabels: hash(JSON.stringify(photos)),
        devQueries: hash(JSON.stringify(queries)),
        profiles: [q4.profile, fp32.profile].map((profile) => ({
          ...profile,
          lock: hash(JSON.stringify(locks[profile.dtype])),
        })),
        image,
        text,
        allDevOverlap,
        pass,
      },
      null,
      2,
    ),
  );
  if (!pass) process.exitCode = 1;
} else await embed(mode);
