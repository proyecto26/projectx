// Build web first, then run node --test apps/web/product-search.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { launchSearchBrowser, waitForPage } from "./search-browser.mjs";
import { down, json, listen, range, startStack } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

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
      "fallback",
      "mode",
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
  const browser = await launchSearchBrowser(t);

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
        waitForPage(
          page,
          (n) => document.querySelectorAll("article").length === n,
          count,
        ),
    };
  }
  const resultNames = (count) => range(1, count).map(({ name }) => name);

  await t.test("sort labels fit without stretching", async () => {
    const { page } = await visit("/marketplace?category=Sports");
    const sort = page.getByLabel("Sort products");
    const filters = page.getByRole("button", { name: "Filters (1)" });
    for (const width of [320, 390, 767, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const { inset, arrow, room } = await sort.evaluate(async (el) => {
        await document.fonts.ready;
        const style = getComputedStyle(el);
        const context = document.createElement("canvas").getContext("2d");
        context.font = style.font;
        const labels = Array.from(
          el.options,
          (o) => context.measureText(o.text).width,
        );
        const left = Number.parseFloat(style.paddingLeft);
        return {
          inset: Number.parseFloat(style.paddingRight),
          // The form style places the arrow 8px from the right edge.
          arrow: Number.parseFloat(style.backgroundSize) + 8,
          room: el.clientWidth - left - Math.floor(Math.max(...labels)),
        };
      });
      assert.ok(inset >= arrow, `chevron needs space at ${width}px`);
      assert.ok(room >= inset, `clipped sort at ${width}px`);
      assert.ok(room - arrow <= 8, `loose sort at ${width}px`);
      const box = await sort.boundingBox();
      assert.ok(box.height >= 44 && box.x + box.width <= width);
      if (width < 1024) {
        const button = await filters.boundingBox();
        assert.equal(button.y, box.y, `wrapped controls at ${width}px`);
        assert.ok(button.height >= 44 && button.x + button.width < box.x);
      }
    }
    await page.close();
  });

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
    await waitForPage(
      page,
      () => document.activeElement?.textContent === "Showing all 30 products",
    );
    assert.equal(await more.count(), 0);

    await page.getByLabel("Sort products").selectOption("Price: low to high");
    await page.waitForURL(/sort=asc/);
    await page.getByText("Result 30").waitFor();
    assert.deepEqual(await names(), resultNames(30).reverse());
    assert.equal(calls.search.length, 3, "sorting must not search again");
    await page.close();
  });

  await t.test(
    "price order starts at the cheapest result on the last page without reranking",
    async () => {
      const { page, more, names, results } = await visit(
        "/marketplace?search=golf&category=Sports",
      );
      const sort = page.getByLabel("Sort products");
      await sort.selectOption("asc");
      await page.getByText("Result 30", { exact: true }).waitFor();
      assert.deepEqual(await names(), resultNames(30).reverse().slice(0, 12));
      await more.click();
      await results(24);
      assert.deepEqual(await names(), resultNames(30).reverse().slice(0, 24));
      assert.deepEqual(calls.search, [
        { q: "golf", categories: ["Sports"] },
        { cursor: "12", reorder: "asc" },
        { cursor: "12-asc" },
      ]);
      await sort.selectOption("desc");
      await page.getByText("Result 1", { exact: true }).waitFor();
      assert.deepEqual(await names(), resultNames(12));
      await sort.selectOption("");
      await page.waitForURL((url) => !url.searchParams.has("sort"));
      await more.click();
      await results(24);
      assert.deepEqual(await names(), resultNames(24));
      assert.deepEqual(calls.search.at(-1), { cursor: "12" });
      await page.close();
    },
  );

  await t.test(
    "plain categories and search fallback keep the order on every page",
    async () => {
      for (const suffix of ["", "&search=golf"]) {
        const { page, more, names, results } = await visit(
          "/marketplace?category=Sports",
        );
        if (suffix) {
          control.answer = down;
          await page.goto(origin + "/marketplace?category=Sports&search=golf", {
            waitUntil: "networkidle",
          });
        }
        await page.getByLabel("Sort products").selectOption("asc");
        await page.getByText("Result 213", { exact: true }).waitFor();
        assert.equal((await names())[0], "Result 213");
        await more.click();
        await results(13);
        assert.deepEqual(
          await names(),
          range(201, 213)
            .reverse()
            .map((p) => p.name),
        );
        assert.deepEqual(calls.product.at(-1), {
          category: "Sports",
          ...(suffix && { search: "golf" }),
          page: "2",
          limit: "12",
          sort: "asc",
        });
        await page.close();
      }
    },
  );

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

  await t.test("turning semantic search off replaces its lists", async () => {
    const { page, names } = await visit("/marketplace");
    const field = page.getByRole("searchbox");
    const search = async (text) => {
      await field.fill(text);
      await field.press("Enter");
      await page.getByRole("heading", { name: text }).waitFor();
    };
    control.mode = "hybrid";
    await search("golf");
    await search("tennis");
    control.mode = null;
    control.answer = (_body, res) => {
      json(res, {
        products: range(5, 5),
        cursor: null,
        totalEstimate: 1,
        totalIsCapped: false,
        degraded: false,
        mode: "lexical",
      });
      return true;
    };
    await search("golf");
    await page.getByText("1 item", { exact: true }).waitFor();
    assert.deepEqual(await names(), ["Result 5"]);
    await page.close();
  });

  await t.test(
    "an outage replaces a list that was already degraded",
    async () => {
      // Without its query vector, search still answers and pages
      const degraded = (body, res) => {
        json(res, {
          products: body.cursor ? range(13, 24) : range(1, 12),
          cursor: body.cursor ? null : "12",
          totalEstimate: 24,
          totalIsCapped: false,
          degraded: true,
          mode: "lexical",
        });
        return true;
      };
      const { page, more, names, results } = await visit("/marketplace");
      const field = page.getByRole("searchbox");
      const search = async (text) => {
        await field.fill(text);
        await field.press("Enter");
        await page.getByRole("heading", { name: text }).waitFor();
      };
      control.answer = degraded;
      await search("golf");
      await search("tennis");
      control.answer = down;
      await search("golf");
      await page.getByText("Result 201", { exact: true }).waitFor();
      await more.click();
      await results(13);
      assert.equal((await names())[0], "Result 201");
      await page.close();
    },
  );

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
        mode: "lexical",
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

  await t.test("a semantic list doesn't count matches", async () => {
    control.mode = "hybrid";
    const { page, more, results } = await visit("/marketplace?search=golf");
    await page.getByText("Showing the best 12 matches").waitFor();
    assert.equal(await page.getByText("30 items").count(), 0);
    await more.click();
    await results(24);
    await more.click();
    await page.getByText("Showing all 30 products").waitFor();
    control.mode = undefined;
    await page.close();
  });
});

const thumbnail = (id) => `assets/${id}-1-${"a".repeat(64)}.webp`;
const original = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>";

function thumbnailResults(_body, res) {
  const products = range(1, 5).map((item) => ({ ...item, imageUrl: original }));
  json(res, {
    products,
    scores: [
      { productId: 1, thumbnailKey: thumbnail(1) },
      { productId: 2, thumbnailKey: thumbnail(2) },
      { productId: 3 },
      { productId: 4, thumbnailKey: "assets/../staging/private" },
      { productId: 6, thumbnailKey: thumbnail(6) },
    ],
    totalEstimate: products.length,
    mode: "hybrid",
  });
  return true;
}

test("search thumbnails use the public bucket and recover on a missing object", async (t) => {
  const host = "https://images.example.org:8443";
  const bucket = `${host}/projectx-assets/`;
  const { origin, control } = await startStack(t, { S3_PUBLIC_URL: bucket });
  control.answer = thumbnailResults;
  const { products } = await (
    await fetch(`${origin}/catalog-search?cursor=page2`)
  ).json();
  assert.deepEqual(
    products.map((p) => p.thumbnailUrl),
    [
      bucket + thumbnail(1),
      bucket + thumbnail(2),
      undefined,
      undefined,
      undefined,
    ],
  );
  assert.ok(
    products.every((p) => p.imageUrl === original && !("thumbnailKey" in p)),
  );
  const browser = await launchSearchBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const fetched = new Set();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(`${origin}/`)) return route.continue();
    if (!url.startsWith(`${host}/`)) return route.abort();
    fetched.add(url);
    if (url === bucket + thumbnail(1))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: original.split(",")[1],
      });
    return route.fulfill({ status: 404 });
  });
  const response = await page.goto(`${origin}/marketplace?search=vase`, {
    waitUntil: "networkidle",
  });
  const policy = response.headers()["content-security-policy"];
  assert.deepEqual(
    policy
      .split(";")
      .filter((directive) => directive.includes(host))
      .map((directive) => directive.trim().split(" ")[0]),
    ["img-src"],
  );
  assert.ok(!policy.includes("projectx-assets"));
  assert.deepEqual(
    fetched,
    new Set([bucket + thumbnail(1), bucket + thumbnail(2)]),
  );
  const images = page.locator("article img");
  assert.deepEqual(
    await images.evaluateAll((items) =>
      items.map((img) => img.getAttribute("src")),
    ),
    [bucket + thumbnail(1), original, original, original, original],
  );
});

test("unconfigured and untrusted storage URLs leave the source image and policy alone", async (t) => {
  for (const value of [
    "",
    "https://user@storage.invalid/bucket",
    "https://*.invalid",
    "https://storage.invalid/bucket?key=1",
    "http://storage.invalid/bucket",
  ]) {
    await t.test(value || "unset", async (scenario) => {
      const { origin, control } = await startStack(scenario, {
        S3_PUBLIC_URL: value,
      });
      control.answer = thumbnailResults;
      const page = await fetch(`${origin}/marketplace?search=vase`);
      assert.equal(page.status, 200);
      assert.ok(
        !page.headers.get("content-security-policy").includes(".invalid"),
      );
      const html = await page.text();
      assert.ok(!html.includes(thumbnail(1)));
      assert.ok(html.includes("data:image/svg+xml"));
    });
  }
});
