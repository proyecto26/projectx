// Build web first, then run node --test apps/web/product-search.test.mjs.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { chromium } from "playwright";
import { startWeb } from "./start-web.mjs";

const productAt = (id, name = `Result ${id}`) => ({
  id,
  name,
  estimatedPrice: 100 - id,
  status: "Available",
  category: "Sports",
});
const range = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => productAt(from + i));

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

const json = (res, body, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

/** 30 results in three pages, like the search service. `answer` can take over. */
async function startStack(t) {
  const calls = { search: [], product: [] };
  const control = { answer: null, categoriesDown: false };
  const product = await listen(t, (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/product/categories")
      return json(res, ["Sports"], control.categoriesDown ? 503 : 200);
    calls.product.push(Object.fromEntries(url.searchParams));
    const page = Number(url.searchParams.get("page"));
    json(res, {
      products: page > 1 ? [productAt(213)] : range(201, 212),
      total: 13,
    });
  });
  const search = await listen(t, async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.search.push(body);
    if (control.answer?.(body, res, req)) return;
    const offset = body.cursor ? Number(body.cursor) : 0;
    const total = body.q === "nothing" ? 0 : 30;
    const products = range(offset + 1, Math.min(offset + 12, total));
    json(res, {
      products: body.suggest ? products.slice(0, 5) : products,
      cursor: !body.suggest && offset + 12 < total ? `${offset + 12}` : null,
      totalEstimate: total,
      totalIsCapped: body.q === "capped",
      degraded: false,
    });
  });
  const origin = await startWeb(t, product, { SEARCH_API_URL: search });
  return { origin, calls, control };
}

const down = (_body, res) => {
  json(res, { statusCode: 503, code: "SEARCH_UNAVAILABLE" }, 503);
  return true;
};

/** What a proxy may answer in place of the service */
const maintenance = (_body, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<h1>Back soon</h1>");
  return true;
};

test("search web route", { timeout: 60000 }, async (t) => {
  const { origin, calls, control } = await startStack(t);
  const get = (query) => fetch(`${origin}/catalog-search?${query}`);
  t.beforeEach(() => {
    calls.search.length = calls.product.length = 0;
    control.answer = null;
  });

  await t.test("sends a typed request and hides the scores", async () => {
    const response = await get("search=%20golf%20&category=Sports");
    const page = await response.json();
    assert.deepEqual(calls.search, [{ q: "golf", categories: ["Sports"] }]);
    assert.deepEqual(Object.keys(page).sort(), [
      "degraded",
      "next",
      "products",
      "total",
      "totalIsCapped",
    ]);
    assert.deepEqual(page.next, { cursor: "12" });
  });
  await t.test("a cursor travels alone", async () => {
    await get("search=golf&category=Sports&cursor=12");
    assert.deepEqual(calls.search, [{ cursor: "12" }]);
  });
  await t.test("suggestions are bounded", async () => {
    const page = await (await get("suggest=1&search=golf")).json();
    assert.deepEqual(calls.search, [{ q: "golf", suggest: true }]);
    assert.equal(page.products.length, 5);
    assert.equal(page.next, null);
  });
  await t.test("long text is cut to the limit of the service", async () => {
    await get(`search=${"a".repeat(500)}`);
    assert.equal(calls.search[0].q.length, 200);
  });
  await t.test("an outage degrades the first page only", async () => {
    control.answer = down;
    const page = await (await get("search=golf&category=Sports")).json();
    assert.equal(page.degraded, true);
    assert.deepEqual(page.next, { page: 2 });
    assert.deepEqual(calls.product[0], {
      category: "Sports",
      search: "golf",
      page: "1",
      limit: "12",
    });
    assert.equal((await get("cursor=12")).status, 502);
    assert.equal(calls.product.length, 1);
  });
  await t.test("a 200 that isn't a result counts as an outage", async () => {
    control.answer = maintenance;
    const page = await (await get("search=golf")).json();
    assert.deepEqual([page.products.length, page.degraded], [12, true]);
    assert.equal((await get("cursor=12")).status, 502);
  });
  await t.test("suggestions stay bounded in an outage", async () => {
    control.answer = down;
    const page = await (await get("suggest=1&search=golf")).json();
    assert.equal(calls.product[0].limit, "5");
    assert.equal(page.next, null);
  });
  await t.test("a fallback list stays on the product service", async () => {
    const page = await (await get("search=golf&page=2")).json();
    assert.equal(calls.search.length, 0);
    assert.deepEqual(
      [page.products.length, page.degraded, page.next],
      [1, true, null],
    );
  });
  await t.test("expired and foreign cursors ask for a new search", async () => {
    for (const status of [410, 400]) {
      control.answer = (_body, res) => {
        json(res, { statusCode: status }, status);
        return true;
      };
      assert.equal((await get("cursor=12")).status, 410);
    }
  });
  await t.test("bad requests stop here", async () => {
    assert.equal((await get("search=%20")).status, 400);
    assert.equal((await get("search=golf&page=0")).status, 400);
    assert.equal(calls.search.length + calls.product.length, 0);
  });
  await t.test("leaving cancels the search without a fallback", async () => {
    const received = Promise.withResolvers();
    const closed = Promise.withResolvers();
    control.answer = (_body, res) => {
      res.once("close", closed.resolve);
      received.resolve();
      return true;
    };
    const controller = new AbortController();
    const request = fetch(`${origin}/catalog-search?search=golf`, {
      signal: controller.signal,
    });
    await received.promise;
    controller.abort();
    await assert.rejects(request);
    await closed.promise;
    assert.equal(calls.product.length, 0);
  });
});

test("search without SEARCH_API_URL", { timeout: 30000 }, async (t) => {
  const product = await listen(t, (_req, res) =>
    json(res, { products: range(1, 2), total: 2 }),
  );
  const origin = await startWeb(t, product);
  const page = await fetch(`${origin}/catalog-search?search=golf`);
  assert.equal((await page.json()).degraded, true);
  const next = await fetch(`${origin}/catalog-search?cursor=12`);
  assert.equal(next.status, 410);
});

test("search results page", { timeout: 90000 }, async (t) => {
  const { origin, calls, control } = await startStack(t);
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  t.after(() => browser.close());

  async function visit(path) {
    calls.search.length = calls.product.length = 0;
    control.answer = null;
    control.categoriesDown = false;
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.goto(origin + path, { waitUntil: "networkidle" });
    return {
      page,
      more: page.getByRole("button", { name: "Show more products" }),
      retry: page.getByRole("button", { name: "Try again" }),
      names: () => page.locator("article h2").allTextContents(),
      results: (count) =>
        page.waitForFunction(
          (n) => document.querySelectorAll("article").length === n,
          count,
        ),
    };
  }
  const resultNames = (count) => range(1, count).map(({ name }) => name);

  await t.test("loads pages in order and keeps the focus", async () => {
    const { page, more, names, results } = await visit(
      "/marketplace?search=golf",
    );
    assert.equal(calls.search.length, 1, "hydration must not search again");
    await more.focus();
    await page.keyboard.press("Enter");
    await results(24);
    await page.getByText("Showing 24 of 30 products").waitFor();
    assert.ok(await more.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Enter");
    await results(30);
    assert.deepEqual(await names(), resultNames(30));
    await page.waitForFunction(
      () => document.activeElement?.textContent === "Showing all 30 products",
    );
    assert.equal(await more.count(), 0);

    await page
      .getByLabel("Sort loaded products")
      .selectOption("Price: low to high");
    await page.waitForURL(/sort=asc/);
    await page.getByText("Result 30").waitFor();
    assert.deepEqual(await names(), resultNames(30).reverse());
    assert.equal(calls.search.length, 3, "sorting must not search again");
    await page.close();
  });

  await t.test("an expired search runs again", async () => {
    const { page, more, names, results } = await visit(
      "/marketplace?search=golf",
    );
    let expired = false;
    control.answer = (body, res) => {
      if (!body.cursor || expired) return false;
      expired = true;
      json(res, { statusCode: 410, code: "SEARCH_EXPIRED" }, 410);
      return true;
    };
    await more.click();
    await results(24);
    assert.deepEqual(await names(), resultNames(24));
    assert.deepEqual(calls.search, [
      { q: "golf" },
      { cursor: "12" },
      { q: "golf" },
      { cursor: "12" },
    ]);
    assert.equal(await page.getByRole("alert").count(), 0);
    await page.close();
  });

  await t.test("leaving an expired search loads nothing else", async () => {
    const { page, more, results } = await visit("/marketplace?search=golf");
    const restarted = Promise.withResolvers();
    control.answer = (body, res) => {
      if (body.cursor === "12") {
        json(res, { statusCode: 410, code: "SEARCH_EXPIRED" }, 410);
        return true;
      }
      if (body.q !== "golf") return false;
      restarted.resolve(); // Never answers
      return true;
    };
    await more.click();
    await restarted.promise;
    const field = page.getByRole("searchbox");
    await field.fill("tennis");
    await field.press("Enter");
    await page.getByRole("heading", { name: "tennis" }).waitFor();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    await results(12);
    assert.deepEqual(calls.search.at(-1), { q: "tennis" });
    await page.close();
  });

  await t.test("an outage replaces the ranking of a past visit", async () => {
    const { page, more, names, results } = await visit(
      "/marketplace?search=golf",
    );
    const field = page.getByRole("searchbox");
    await field.fill("tennis");
    await field.press("Enter");
    await page.getByRole("heading", { name: "tennis" }).waitFor();
    control.answer = down;
    await field.fill("golf");
    await field.press("Enter");
    await page.getByText("Search is limited right now").waitFor();
    assert.equal((await names())[0], "Result 201");
    await more.click();
    await results(13);
    await page.close();
  });

  await t.test(
    "a late page doesn't undo the switch to the fallback",
    async () => {
      const { page, more, names } = await visit("/marketplace?search=golf");
      const asked = Promise.withResolvers();
      let late;
      control.answer = (body, res) => {
        if (!body.cursor) return down(body, res);
        late = res;
        asked.resolve();
        return true;
      };
      await more.click();
      await asked.promise;
      await page.getByRole("searchbox").press("Enter");
      await page.getByText("Search is limited right now").waitFor();
      json(late, {
        products: range(13, 24),
        cursor: "24",
        totalEstimate: 30,
        totalIsCapped: false,
        degraded: false,
      });
      await page.waitForTimeout(500);
      assert.deepEqual(
        await names(),
        range(201, 212).map(({ name }) => name),
      );
      await page.close();
    },
  );

  await t.test("results don't need the categories", async () => {
    const { page, results } = await visit("/marketplace");
    control.categoriesDown = true;
    await page.goto(`${origin}/marketplace?search=golf`);
    await results(12);
    await page.close();
  });

  await t.test("a failed page keeps the list and can be retried", async () => {
    const { page, more, retry, results } = await visit(
      "/marketplace?search=golf",
    );
    control.answer = down;
    await more.click();
    await page.getByText("Couldn’t load more products.").waitFor();
    await results(12);
    assert.equal(calls.product.length, 0);
    control.answer = null;
    await retry.click();
    await results(24);
    assert.equal(await page.getByRole("alert").count(), 0);
    await page.close();
  });

  await t.test("a degraded list pages and recovers", async () => {
    const { page, results } = await visit("/marketplace");
    control.answer = down;
    const field = page.getByRole("searchbox");
    await field.fill("golf");
    await field.press("Enter");
    await page.getByText("Search is limited right now").waitFor();
    await page.getByRole("button", { name: "Show more products" }).click();
    await results(13);
    control.answer = null;
    await page.getByRole("button", { name: "Try again" }).click();
    await page
      .getByText("Search is limited right now")
      .waitFor({ state: "hidden" });
    await page.getByText("Result 1", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.tagName),
      "H1",
    );
    await page.close();
  });

  await t.test("the header search keeps the category", async () => {
    const { page } = await visit("/marketplace?category=Sports");
    const field = page.getByRole("searchbox");
    await field.fill("nothing");
    await field.press("Enter");
    await page.getByText("No products found").waitFor();
    assert.deepEqual(calls.search.at(-1), {
      q: "nothing",
      categories: ["Sports"],
    });
    await page.getByRole("button", { name: "Search all categories" }).click();
    await page.waitForURL(`${origin}/marketplace?search=nothing`);
    await page.goBack();
    await page.waitForURL(/category=Sports/);
    await page.goBack();
    await page.getByText("Result 201").waitFor();
    assert.equal(await field.inputValue(), "");
    await page.close();
  });

  await t.test("a capped total says there may be more", async () => {
    const { page } = await visit("/marketplace?search=capped");
    await page.getByText("30+ items").waitFor();
    await page.close();
  });
});
