// From the repository root, run node apps/web/build-icons.mjs after changing the artwork.
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const asset = (name) => new URL(`./public/${name}`, import.meta.url);

// Keep one transparent master outside public/. The header only downloads a
// 128 px rendition. All install surfaces receive an opaque square canvas.
async function renderArtwork(page) {
  const source = await readFile(
    new URL("./artwork/projectx.png", import.meta.url),
  );
  return page.evaluate(
    async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      if (
        image.naturalWidth !== image.naturalHeight ||
        image.naturalWidth < 512
      ) {
        throw new Error("Use square artwork at least 512 px wide");
      }
      function render(size, scale = 1) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        context.imageSmoothingQuality = "high";
        if (scale < 1) {
          const sky = context.createLinearGradient(0, 0, 0, size);
          sky.addColorStop(0, "#061735");
          sky.addColorStop(1, "#143f70");
          context.fillStyle = sky;
          context.fillRect(0, 0, size, size);
        }
        const width = Math.round(size * scale);
        const offset = (size - width) / 2;
        context.drawImage(image, offset, offset, width, width);
        return canvas.toDataURL("image/png").split(",")[1];
      }
      return {
        mark: render(128),
        frames: [16, 32, 48].map((size) => ({ size, png: render(size) })),
        // The outer tips of the cloud and the hanging containers must fit
        // inside the maskable icon's safe circle (40% radius).
        icons: [180, 192, 512].map((size) => ({
          size,
          png: render(size, size === 180 ? 0.88 : 0.74),
        })),
      };
    },
    `data:image/png;base64,${source.toString("base64")}`,
  );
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
  const { mark, icons, frames } = await renderArtwork(page);
  // Keep /logo.svg self-contained for existing header and layout consumers.
  await writeFile(
    asset("logo.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128"><image width="128" height="128" href="data:image/png;base64,${mark}"/></svg>\n`,
  );
  for (const { size, png } of icons) {
    await writeFile(asset(`buyer-${size}.png`), Buffer.from(png, "base64"));
  }
  await writeFile(
    asset("favicon.ico"),
    favicon(
      frames.map(({ size, png }) => ({
        size,
        png: Buffer.from(png, "base64"),
      })),
    ),
  );
} finally {
  await browser.close();
}
