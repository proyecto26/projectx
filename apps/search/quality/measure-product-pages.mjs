import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

function canonical(value, hosts) {
  const url = typeof value === "string" && URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !hosts.includes(url.hostname)
  )
    throw new Error("Invalid benchmark URL");
  url.hash = "";
  return url.href;
}

// Validate the entire list before the first request. Never print a URL,
// response body or exception from an origin.
export async function measureProductPages(input, hosts, read, signal) {
  const list = JSON.parse(input);
  if (!Array.isArray(list) || !list.length || list.length > 100)
    throw new Error("Invalid benchmark size");
  const cases = list.map(({ url, imageUrl }) => ({
    url: canonical(url, hosts.pageHosts),
    expected: canonical(imageUrl, hosts.imageHosts),
  }));
  if (new Set(cases.map(({ url }) => url)).size !== cases.length)
    throw new Error("Repeated product page");
  const outcomes = [];
  for (const { url, expected } of cases) {
    signal.throwIfAborted();
    try {
      const { selectedUrl } = await read(url, signal);
      outcomes.push(selectedUrl === expected ? "match" : "mismatch");
    } catch {
      signal.throwIfAborted();
      outcomes.push("failed");
    }
  }
  const matches = outcomes.filter((value) => value === "match").length;
  return {
    sha256: createHash("sha256").update(input).digest("hex"),
    total: cases.length,
    matches,
    fraction: matches / cases.length,
    outcomes,
  };
}

if (import.meta.main) {
  const [mode, file, pages, images] = process.argv.slice(2);
  if (mode !== "--approved" || !file || !pages || !images) {
    console.error(
      "Usage: node measure-product-pages.mjs --approved list.json page-hosts image-hosts",
    );
    process.exitCode = 2;
  } else {
    try {
      const { createProductPageImageReader } = await import(
        "../dist/app/products/product-page-image.js"
      );
      const hosts = {
        pageHosts: pages.split(","),
        imageHosts: images.split(","),
      };
      const report = await measureProductPages(
        await readFile(file, "utf8"),
        hosts,
        createProductPageImageReader({ ...hosts, pauseMs: 2000 }),
        new AbortController().signal,
      );
      console.log(JSON.stringify(report, null, 2));
      if (report.fraction < 0.8) process.exitCode = 1;
    } catch {
      console.error(
        "Check the search build, approved host lists and benchmark file.",
      );
      process.exitCode = 2;
    }
  }
}
