// From the repository root, run node apps/web/build-icons.mjs after changing the artwork.
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const asset = (name) => new URL(`./public/${name}`, import.meta.url);

async function rasterize(page, name, type, sizes) {
  const bytes = await readFile(asset(name));
  const pngs = await page.evaluate(
    async ({ src, sizes }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      if (image.naturalWidth !== image.naturalHeight) {
        throw new Error("Use square artwork to avoid stretching the icon");
      }

      return sizes.map((size) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, size, size);
        return canvas.toDataURL("image/png").split(",")[1];
      });
    },
    { src: `data:${type};base64,${bytes.toString("base64")}`, sizes },
  );
  return sizes.map((size, i) => ({
    size,
    png: Buffer.from(pngs[i], "base64"),
  }));
}

// ICO can store PNG frames directly after its six-byte header and directory.
function favicon(frames) {
  const directory = Buffer.alloc(6 + frames.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  frames.forEach(({ size, png }, index) => {
    const pos = 6 + index * 16;
    directory[pos] = size;
    directory[pos + 1] = size;
    directory.writeUInt16LE(1, pos + 4);
    directory.writeUInt16LE(32, pos + 6);
    directory.writeUInt32LE(png.length, pos + 8);
    directory.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  });
  return Buffer.concat([directory, ...frames.map(({ png }) => png)]);
}

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
try {
  const page = await browser.newPage();
  const icons = await rasterize(
    page,
    "projectx.jpeg",
    "image/jpeg",
    [180, 192, 512],
  );
  const frames = await rasterize(
    page,
    "logo.svg",
    "image/svg+xml",
    [16, 32, 48],
  );
  for (const { size, png } of icons) {
    await writeFile(asset(`buyer-${size}.png`), png);
  }
  await writeFile(asset("favicon.ico"), favicon(frames));
} finally {
  await browser.close();
}
