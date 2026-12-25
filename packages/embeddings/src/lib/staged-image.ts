import { createHash } from "node:crypto";
import sharp from "sharp";

import { MAX_BLOB_BYTES } from "./blob-reader";
import { MAX_IMAGE_PIXELS } from "./image-guard";

export class StagedImageError extends Error {
  constructor(
    readonly code: "too_large" | "unsupported_image" | "decode_failed",
  ) {
    super(code);
    this.name = "StagedImageError";
  }
}

const formats = {
  jpeg: { ext: "jpg", contentType: "image/jpeg" },
  png: { ext: "png", contentType: "image/png" },
  webp: { ext: "webp", contentType: "image/webp" },
} as const;

function sniff(bytes: Buffer) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "jpeg";
  if (bytes.toString("hex", 0, 8) === "89504e470d0a1a0a") return "png";
  if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  )
    return "webp";
  throw new StagedImageError("unsupported_image");
}

/** sharp reads an animated PNG as a still one. Its acTL chunk precedes the pixels. */
function isAnimatedPng(bytes: Buffer) {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "acTL" || type === "IDAT") return type === "acTL";
  }
  return false;
}

const palette = [
  ["black", 0, 0, 0],
  ["gray", 128, 128, 128],
  ["white", 255, 255, 255],
  ["red", 255, 0, 0],
  ["orange", 255, 165, 0],
  ["yellow", 255, 255, 0],
  ["green", 0, 180, 0],
  ["cyan", 0, 255, 255],
  ["blue", 0, 0, 255],
  ["purple", 128, 0, 128],
  ["pink", 255, 160, 200],
  ["brown", 140, 75, 30],
] as const;

// Count a small RGBA sample. Palette order breaks ties deterministically.
function dominantColors(pixels: Buffer) {
  const counts = palette.map(() => 0);
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (!alpha) continue;
    visible += alpha;
    let min = Number.POSITIVE_INFINITY;
    let best = 0;
    for (const [index, [, r, g, b]] of palette.entries()) {
      const distance =
        (pixels[i] - r) ** 2 +
        (pixels[i + 1] - g) ** 2 +
        (pixels[i + 2] - b) ** 2;
      if (distance < min) {
        best = index;
        min = distance;
      }
    }
    counts[best] += alpha;
  }
  return palette
    .map(([name], i) => ({ name, count: counts[i] }))
    .filter(({ count }) => count > 0 && count * 10 >= visible)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(({ name }) => name);
}

/**
 * Checks the type and the dimensions from the header, nothing is decoded: a
 * still JPEG, PNG or WebP of at most MAX_IMAGE_PIXELS, or StagedImageError.
 */
export async function inspectImageHeader(bytes: Buffer) {
  const format = sniff(bytes);
  // Without its own limit, which would hide a large canvas behind a read error
  const metadata = await sharp(bytes, { limitInputPixels: false })
    .metadata()
    .catch(() => {
      throw new StagedImageError("decode_failed");
    });
  if (
    metadata.format !== format ||
    (metadata.pages ?? 1) > 1 ||
    (format === "png" && isAnimatedPng(bytes))
  )
    throw new StagedImageError("unsupported_image");
  const { width, height } = metadata.autoOrient;
  if (width * height > MAX_IMAGE_PIXELS)
    throw new StagedImageError("too_large");
  return { ...formats[format], width, height };
}

/** Inspect private bytes before reserving their immutable publication key. */
export async function inspectStagedImage(input: Uint8Array) {
  if (input.byteLength > MAX_BLOB_BYTES)
    throw new StagedImageError("too_large");
  const bytes = Buffer.from(input);
  const header = await inspectImageHeader(bytes);
  try {
    const sample = await sharp(bytes, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: "warning",
    })
      .resize(64, 64, { fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer();
    return {
      ...header,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      colors: dominantColors(sample),
    };
  } catch {
    throw new StagedImageError("decode_failed");
  }
}
