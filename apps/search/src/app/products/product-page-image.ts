import { inspectImageHeader } from "@projectx/embeddings/ingestion";
import { SEARCH_IMAGE_MAX_BYTES } from "@projectx/models";
import { Parser } from "htmlparser2";
import {
  createOriginReader,
  OriginError,
  withOriginDeadline,
} from "../activities/download-origin";

export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
type Source = "json-ld" | "og:image" | "twitter:image" | "img";

function text(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function firstImage(image: unknown) {
  for (const item of Array.isArray(image) ? image : [image]) {
    const value = record(item)
      ? (text(item.contentUrl) ?? text(item.url))
      : text(item);
    if (value) return value;
  }
}

// Only descend into known containers. Other nodes can describe a logo,
// an author or a list of unrelated products.
function productImage(node: unknown, depth = 0): string | undefined {
  if (depth > 8) return;
  for (const entry of Array.isArray(node) ? node : [node]) {
    if (!record(entry)) continue;
    const type = entry["@type"];
    const isProduct = (Array.isArray(type) ? type : [type]).some(
      (name) =>
        typeof name === "string" &&
        /^(?:https?:\/\/schema\.org\/)?Product$/i.test(name),
    );
    const image =
      (isProduct ? firstImage(entry.image) : undefined) ??
      productImage(entry.mainEntity, depth + 1) ??
      productImage(entry["@graph"], depth + 1);
    if (image) return image;
  }
}

function label(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** HTML callbacks only. No script execution, DOM or subresource loading. */
function selectImage(bytes: Buffer, finalUrl: URL) {
  const html = bytes.toString("utf8").trimStart();
  if (!html.startsWith("<") || html.includes("\0"))
    throw new OriginError("origin_denied");
  let depth = 0;
  let script: string | undefined;
  let base: string | undefined;
  let largest = 0;
  let onlyImage: string | null | undefined;
  let heading = "";
  let headings = 0;
  let inHeading = false;
  const imagesByLabel = new Map<string, string | null>();
  const choices: Partial<Record<Source, string>> = {};
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++depth > 256) throw new OriginError("too_large");
      if (
        name === "script" &&
        attrs.type?.trim().toLowerCase() === "application/ld+json"
      )
        script = "";
      if (name === "h1") {
        headings++;
        inHeading = true;
      }
      if (name === "base") base ??= text(attrs.href);
      if (name === "meta") {
        const key = (attrs.property ?? attrs.name)?.trim().toLowerCase();
        if (
          key === "og:image" ||
          key === "og:image:url" ||
          key === "og:image:secure_url"
        )
          choices["og:image"] ??= text(attrs.content);
        if (key === "twitter:image" || key === "twitter:image:src")
          choices["twitter:image"] ??= text(attrs.content);
      }
      if (name === "img") {
        const width = Number(attrs.width);
        const height = Number(attrs.height);
        const src = text(attrs.src);
        if (!src) return;
        onlyImage = onlyImage === undefined ? src : null;
        const alt = label(attrs.alt ?? "");
        if (alt) imagesByLabel.set(alt, imagesByLabel.has(alt) ? null : src);
        const area = width * height;
        if (
          width > 0 &&
          height > 0 &&
          Number.isSafeInteger(area) &&
          area > largest
        ) {
          choices.img = src;
          largest = area;
        }
      }
    },
    ontext(value) {
      if (script !== undefined) script += value;
      else if (inHeading) heading += value;
    },
    onclosetag(name) {
      depth--;
      if (name === "h1") inHeading = false;
      if (name !== "script" || script === undefined) return;
      try {
        choices["json-ld"] ??= productImage(JSON.parse(script));
      } catch {
        // Invalid structured data does not invalidate other metadata.
      }
      script = undefined;
    },
  });
  parser.end(html);
  // Without dimensions, an exact unique title can distinguish the main
  // image from related products. Never guess between multiple matches.
  if (onlyImage) choices.img ??= onlyImage;
  else if (headings === 1)
    choices.img ??= imagesByLabel.get(label(heading)) ?? undefined;

  const baseUrl = base ? URL.parse(base, finalUrl) : finalUrl;
  for (const source of [
    "json-ld",
    "og:image",
    "twitter:image",
    "img",
  ] as const) {
    const value = choices[source];
    if (!value) continue;
    const image = URL.parse(value, baseUrl ?? finalUrl);
    if (!image) throw new OriginError("origin_denied");
    image.hash = "";
    return { source, value: image.href };
  }
  throw new OriginError("fetch_failed");
}

/** Read one main image for photo search. The caller controls both allowlists.
 * The selected URL is for local evaluation only. Never log it or expose it to the client. */
export function createProductPageImageReader(hosts: {
  pageHosts: readonly string[];
  imageHosts: readonly string[];
  /** For sequential quality runs, including each redirect. */
  pauseMs?: number;
}) {
  const page = createOriginReader(hosts.pageHosts, {
    maxBytes: MAX_PAGE_BYTES,
    contentTypes: ["text/html"],
    pauseMs: hosts.pauseMs,
  });
  const image = createOriginReader(hosts.imageHosts, {
    maxBytes: SEARCH_IMAGE_MAX_BYTES,
    contentTypes: ["image/jpeg", "image/png", "image/webp"],
    pauseMs: hosts.pauseMs,
  });
  return (origin: string, cancellation: AbortSignal) =>
    withOriginDeadline(cancellation, async (signal) => {
      const document = await page(origin, signal);
      const selected = selectImage(document.bytes, document.url);
      const { bytes, contentType } = await image(selected.value, signal);
      const header = await inspectImageHeader(bytes);
      if (contentType !== header.contentType)
        throw new OriginError("origin_denied");
      return {
        buffer: bytes,
        contentType,
        source: selected.source,
        selectedUrl: selected.value,
      };
    });
}
