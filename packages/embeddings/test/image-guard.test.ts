import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  inspectImageHeader,
  inspectStagedImage,
  MAX_BLOB_BYTES,
} from "../src/ingestion";
import { ImageDecodeError } from "../src/lib/embedder";
import { assertDecodableSize, MAX_IMAGE_PIXELS } from "../src/lib/image-guard";

/** A PNG header declaring `width`×`height`, with no pixel data: tiny on disk */
function pngHeader(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", Buffer.alloc(0)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("assertDecodableSize", () => {
  it("accepts an ordinary image", async () => {
    const png = await sharp({
      create: { width: 64, height: 48, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    await expect(assertDecodableSize(png)).resolves.toBeUndefined();
  });

  it("rejects a small file that declares a huge canvas, without decoding it", async () => {
    const bomb = pngHeader(20_000, 20_000);
    expect(bomb.length).toBeLessThan(100);
    expect(20_000 * 20_000).toBeGreaterThan(MAX_IMAGE_PIXELS);
    await expect(assertDecodableSize(bomb)).rejects.toBeInstanceOf(
      ImageDecodeError,
    );
  });

  it("rejects bytes that aren't an image", async () => {
    await expect(
      assertDecodableSize(new TextEncoder().encode("not an image")),
    ).rejects.toBeInstanceOf(ImageDecodeError);
  });
});

describe("inspectStagedImage", () => {
  function image() {
    return sharp({
      create: { width: 8, height: 5, channels: 3, background: "red" },
    });
  }

  it.each([
    "png",
    "jpeg",
    "webp",
  ] as const)("reads %s bytes and hashes the exact object", async (format) => {
    const bytes = await image().toFormat(format).toBuffer();
    const digest = createHash("sha256").update(bytes).digest("hex");
    const info = await inspectStagedImage(bytes);
    expect(info).toEqual({
      sha256: digest,
      bytes: bytes.length,
      contentType: `image/${format}`,
      ext: format === "jpeg" ? "jpg" : format,
      width: 8,
      height: 5,
      colors: ["red"],
    });
    expect(await inspectStagedImage(bytes)).toEqual(info);
  });

  it("reports the displayed dimensions of a rotated JPEG", async () => {
    const bytes = await image()
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(await inspectStagedImage(bytes)).toMatchObject({
      width: 5,
      height: 8,
    });
  });

  it("ranks visible colors by frequency and ignores transparent pixels", async () => {
    const pixels = Buffer.from([
      255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 255,
      255, 255, 0, 255, 255, 255, 0,
    ]);
    const bytes = await sharp(pixels, {
      raw: { width: 3, height: 2, channels: 4 },
    })
      .png()
      .toBuffer();
    expect((await inspectStagedImage(bytes)).colors).toEqual(["blue", "red"]);
  });

  it("omits colors below ten percent and breaks ties by palette order", async () => {
    const pixels = Buffer.from([
      ...Array(5).fill([0, 0, 255]).flat(),
      ...Array(5).fill([255, 0, 0]).flat(),
      0,
      0,
      0,
    ]);
    const bytes = await sharp(pixels, {
      raw: { width: 11, height: 1, channels: 3 },
    })
      .png()
      .toBuffer();
    expect((await inspectStagedImage(bytes)).colors).toEqual(["red", "blue"]);
  });

  it("rejects multi-frame WebP input", async () => {
    const bytes = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, pageHeight: 1, channels: 3 },
    })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    await expect(inspectStagedImage(bytes)).rejects.toMatchObject({
      code: "unsupported_image",
    });
  });

  it("rejects an animated PNG, which sharp reads as a still one", async () => {
    const still = await image().png().toBuffer();
    const chunk = Buffer.alloc(20);
    chunk.writeUInt32BE(8);
    chunk.write("acTL", 4, "latin1");
    chunk.writeUInt32BE(2, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, 16)), 16);
    // After the signature and the 25 bytes of the header chunk
    const bytes = Buffer.concat([
      still.subarray(0, 33),
      chunk,
      still.subarray(33),
    ]);
    expect((await sharp(bytes).metadata()).pages).toBeUndefined();
    await expect(inspectImageHeader(bytes)).rejects.toMatchObject({
      code: "unsupported_image",
    });
  });

  it("rejects a readable header without decodable pixels", async () => {
    const bytes = await image().png().toBuffer();
    const truncated = bytes.subarray(0, bytes.length - 20);
    await expect(assertDecodableSize(truncated)).resolves.toBeUndefined();
    await expect(inspectStagedImage(truncated)).rejects.toMatchObject({
      code: "decode_failed",
    });
    // Nor does the header check decode it
    await expect(inspectImageHeader(truncated)).resolves.toEqual({
      contentType: "image/png",
      ext: "png",
      width: 8,
      height: 5,
    });
    await expect(
      inspectImageHeader(bytes.subarray(0, 20)),
    ).rejects.toMatchObject({ code: "decode_failed" });
  });

  it("rejects unsupported content and images over the byte or pixel budget", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>',
    );
    await expect(inspectStagedImage(svg)).rejects.toMatchObject({
      code: "unsupported_image",
    });
    await expect(
      inspectStagedImage(new Uint8Array(MAX_BLOB_BYTES + 1)),
    ).rejects.toMatchObject({ code: "too_large" });
    await expect(
      inspectStagedImage(pngHeader(10000, 5000)),
    ).rejects.toMatchObject({ code: "too_large" });
  });
});
