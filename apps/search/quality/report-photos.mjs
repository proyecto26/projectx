// Recompute results offline from measure-photos.mjs JSON lines.
import { readFileSync } from "node:fs";
import { summarize } from "./photo-score.mjs";

const read = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const rows = readFileSync(0, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
console.log(
  JSON.stringify(
    summarize(
      read("photos.json"),
      rows,
      read("../../../packages/db/prisma/catalog/catalog.json"),
    ),
    null,
    2,
  ),
);
