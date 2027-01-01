import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { webManifest } from "./src/config/manifest.ts";

const asset = (name) =>
  readFileSync(new URL(`./public/${name}`, import.meta.url));

function checkPng(bytes, size) {
  assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
  assert.equal(bytes.readUInt32BE(16), size);
  assert.equal(bytes.readUInt32BE(20), size);
  assert.equal(
    bytes.toString("ascii", bytes.length - 8, bytes.length - 4),
    "IEND",
  );
}

test("the header ships a self-contained, transparent rendition", () => {
  const svg = asset("logo.svg").toString();
  const embedded = /href="data:image\/png;base64,([^"]+)"/.exec(svg);
  assert.ok(embedded);
  const png = Buffer.from(embedded[1], "base64");
  checkPng(png, 128);
  assert.equal(png[25], 6, "Expected an RGBA header image");
});

test("the installed storefront keeps its identity and maskable icons", () => {
  const manifest = webManifest("Oak & Elm");
  assert.equal(manifest.id, "/marketplace");
  assert.equal(manifest.start_url, manifest.id);
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.name, "Oak & Elm");
  assert.equal(manifest.short_name, manifest.name);

  checkPng(asset("buyer-180.png"), 180);
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(({ src }) => src === `/buyer-${size}.png`);
    assert.ok(icon, `Missing ${size}px install icon`);
    assert.equal(icon.type, "image/png");
    assert.equal(icon.sizes, `${size}x${size}`);
    assert.match(icon.purpose, /\bany\b/);
    assert.match(icon.purpose, /\bmaskable\b/);
    checkPng(asset(icon.src.slice(1)), size);
  }
});

test("the favicon directory points to complete 16, 32 and 48 px PNG frames", () => {
  const ico = asset("favicon.ico");
  const sizes = [16, 32, 48];
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), sizes.length);
  let next = 6 + sizes.length * 16;
  for (const [index, size] of sizes.entries()) {
    const pos = 6 + index * 16;
    assert.equal(ico[pos], size);
    assert.equal(ico[pos + 1], size);
    assert.equal(ico.readUInt16LE(pos + 4), 1);
    assert.equal(ico.readUInt16LE(pos + 6), 32);
    const length = ico.readUInt32LE(pos + 8);
    const offset = ico.readUInt32LE(pos + 12);
    assert.equal(offset, next);
    checkPng(ico.subarray(offset, offset + length), size);
    next += length;
  }
  assert.equal(ico.length, next);
});
