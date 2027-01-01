// Build web first, then run node --test apps/web/mobile-search.test.mjs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createCookieSessionStorage } from "react-router";
import { launchSearchBrowser, waitForPage } from "./search-browser.mjs";
import { startWeb } from "./start-web.mjs";

const buyer = { id: 1, email: "buyer@example.test" };
const secret = randomUUID();

test("mobile search", { timeout: 90000 }, async (t) => {
  const golf = {
    id: 1,
    name: "Golf ball",
    estimatedPrice: 10,
    status: "Available",
    category: "Sports",
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/order/history") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ orders: [] }));
      return;
    }
    const query = url.searchParams.get("search");
    if (url.pathname === "/product/1") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(golf));
      return;
    }
    const products = query === "empty" ? [] : [golf];
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        url.pathname === "/auth/user"
          ? buyer
          : url.pathname === "/product/categories"
            ? ["Sports"]
            : { products, total: products.length },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = await startWeb(
    t,
    `http://127.0.0.1:${server.address().port}`,
    {
      SESSION_SECRET: secret,
    },
  );
  const browser = await launchSearchBrowser(t);
  const storage = createCookieSessionStorage({
    cookie: { name: "__auth", secrets: [secret] },
  });
  const session = await storage.getSession();
  session.set("accessToken", "original");
  session.set("user", buyer);
  const cookie = (await storage.commitSession(session))
    .split(";")[0]
    .slice("__auth=".length);
  for (const width of [390, 768, 1440]) {
    await t.test(`shared storefront header at ${width}px`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        hasTouch: width < 768,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4500);
      const header = page.locator("header");
      const readHeader = async (path) => {
        await page.goto(origin + path, { waitUntil: "networkidle" });
        assert.equal(await header.count(), 1, path);
        const brand = header.getByRole("link", {
          name: "ProjectX",
          exact: true,
        });
        assert.equal(await brand.getAttribute("href"), "/marketplace");
        const mark = brand.locator('img[alt=""]');
        assert.equal(await mark.getAttribute("src"), "/logo.svg");
        assert.ok(await mark.isVisible(), path);
        const side = width < 768 ? 36 : 40;
        assert.deepEqual(
          await mark.evaluate((img) => [
            img.naturalWidth,
            img.width,
            img.height,
          ]),
          [128, side, side],
          path,
        );
        return header.evaluate((el) => ({
          height: el.offsetHeight,
          controls: Array.from(el.querySelectorAll("a,button,input"))
            .filter((item) => item.getClientRects().length)
            .map(
              (item) =>
                item.getAttribute("aria-label") || item.textContent.trim(),
            ),
          background: getComputedStyle(el.parentElement).backgroundImage,
        }));
      };
      const home = await readHeader("/marketplace");
      for (const [rel, href] of [
        ["icon", "/favicon.ico"],
        ["apple-touch-icon", "/buyer-180.png"],
        ["manifest", "/manifest.webmanifest"],
      ]) {
        assert.equal(
          await page.locator(`link[rel="${rel}"]`).getAttribute("href"),
          href,
        );
      }
      assert.deepEqual(await readHeader("/login"), home);
      if (process.env.HEADER_CAPTURE)
        await page.screenshot({
          path: `${process.env.HEADER_CAPTURE}-${width}.png`,
        });
      const email = page.locator('main input[type="email"]');
      await email.fill("buyer@example.test");
      if (width < 768) {
        await header.getByRole("button", { name: "Open search" }).tap();
        await header.getByRole("button", { name: "Close search" }).tap();
      } else {
        await header.getByRole("searchbox").fill("golf");
      }
      assert.equal(await email.inputValue(), "buyer@example.test");
      for (const path of ["/terms", "/privacy", "/credits", "/missing-page"])
        assert.deepEqual(await readHeader(path), home, path);
      await page
        .context()
        .addCookies([{ name: "__auth", value: cookie, url: origin }]);
      await readHeader("/order/1/confirmation");
      assert.ok(
        await header
          .getByRole("button", { name: "Account", exact: true })
          .isVisible(),
      );
      await page.close();
    });
  }
  for (const width of [320, 390, 1440]) {
    await t.test(`${width}px`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 760 },
        hasTouch: width < 768,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const visit = async (path) =>
        page.goto(origin + path, { waitUntil: "networkidle" });
      await visit("/credits");
      assert.ok(await page.locator("main dl a").count());
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
        "The Credits header and long dataset links fit the viewport",
      );
      await visit("/marketplace?category=Sports");
      const open = page.getByRole("button", {
        name: "Open search",
        exact: true,
      });
      const panel = page.locator("header [data-mobile-search]:visible");
      const input = panel.getByRole("searchbox");
      if (width === 1440) {
        assert.equal(await open.count(), 0);
        assert.ok(await page.getByRole("searchbox").isVisible());
      } else {
        await open.tap();
        await input.waitFor();
        assert.ok(await input.evaluate((el) => el === document.activeElement));
        assert.match(
          await page
            .locator("main")
            .evaluate((el) => getComputedStyle(el).filter),
          /blur/,
        );
        assert.equal(
          await page
            .locator("header")
            .first()
            .evaluate((el) => getComputedStyle(el).filter),
          "none",
        );
        await input.fill("empty");
        await panel.getByText("No matching products").waitFor();
        await input.fill("golf");
        await panel.getByRole("link", { name: "Golf ball" }).waitFor();
        await input.press("Enter");
        await page.waitForURL(
          (url) => url.searchParams.get("search") === "golf",
        );
        assert.equal(
          new URL(page.url()).searchParams.get("category"),
          "Sports",
        );
        await open.tap();
        await page.touchscreen.tap(50, 520);
        await panel.waitFor({ state: "hidden" });
        assert.ok(await open.evaluate((el) => el === document.activeElement));
        await open.tap();
        await panel.getByRole("link", { name: "Golf ball" }).tap();
        await page.waitForURL(`${origin}/product/1`);
        await open.tap();
        await input.waitFor();
        await page.touchscreen.tap(50, 520);
        await panel.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Open shopping cart" }).tap();
        await page.getByRole("button", { name: "Close shopping cart" }).tap();
        await visit("/login");
        await open.tap();
        await panel.getByRole("button", { name: "Close search" }).tap();
        await panel.waitFor({ state: "hidden" });
        await page
          .context()
          .addCookies([{ name: "__auth", value: cookie, url: origin }]);
        await page.goto(`${origin}/order/1/history`, { waitUntil: "load" });
        await page
          .getByRole("heading", { name: "Order history", exact: true })
          .waitFor();
        await waitForPage(
          page,
          () => !!window.__reactRouterDataRouter?.state.initialized,
          undefined,
          4500,
        );
        await open.tap();
        await input.waitFor();
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
      }
      await page
        .context()
        .addCookies([{ name: "__auth", value: cookie, url: origin }]);
      await visit("/profile");
      const mark = page.locator('header img[src="/logo.svg"]');
      assert.equal(await mark.isVisible(), width >= 360);
      assert.ok(await open.isVisible());
      await page.evaluate(
        (theme) => {
          document.documentElement.dataset.theme = theme;
          window.scrollTo(0, 8);
        },
        width === 1440 ? "light" : "dark",
      );
      const before = await page.evaluate(() => scrollY);
      if (width < 768) await open.tap();
      else await open.click();
      await input.waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.ok(await input.evaluate((el) => document.activeElement === el));
      const header = await page.locator("header").first().boundingBox();
      const row = await panel.getByRole("search").boundingBox();
      assert.ok(Math.abs(row.y - header.y - header.height) <= 1);
      assert.equal(row.width, width);
      assert.ok(
        await page
          .locator("main")
          .evaluate(
            (el) => el.inert && getComputedStyle(el).filter.includes("blur"),
          ),
      );
      if (process.env.SEARCH_CAPTURE)
        await page.screenshot({
          path: process.env.SEARCH_CAPTURE.replace(".png", `-${width}.png`),
        });
      assert.equal(
        await page.evaluate(
          () => getComputedStyle(document.documentElement).overflow,
        ),
        "hidden",
      );
      await input.fill("golf");
      await panel.getByRole("link", { name: "Golf ball" }).waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      if (process.env.SEARCH_CAPTURE && width === 390)
        await page.screenshot({ path: process.env.SEARCH_CAPTURE });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => scrollY), before);
      assert.ok(await open.evaluate((el) => document.activeElement === el));
      assert.ok(await page.locator("main").evaluate((el) => !el.inert));
      await open.click();
      if (width < 768) await page.touchscreen.tap(50, 520);
      else await page.mouse.click(50, 520);
      await panel.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => scrollY), before);
      await open.click();
      await panel.getByRole("button", { name: "Close search" }).click();
      await panel.waitFor({ state: "hidden" });
      await open.click();
      await input.fill("golf");
      await panel.getByRole("button", { name: "Search", exact: true }).click();
      await page.waitForURL(`${origin}/marketplace?search=golf`);

      assert.deepEqual(errors, []);
      await page.close();
    });
  }
});
