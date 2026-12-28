// Build web first, then run node --test apps/web/photo-search.test.mjs.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createCookieSessionStorage } from "react-router";
import { down, json, listen, range, startStack } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

const MAX_BYTES = 10 * 1024 * 1024;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const photo = { name: "cup.png", mimeType: "image/png", buffer: PNG };
const semantic = { SEARCH_SEMANTIC_ENABLED: "true" };

/** The session of a signed-in shopper */
const storage = createCookieSessionStorage({
  cookie: { name: "__auth", secrets: ["test-secret"] },
});
async function signedIn(id, token = "token") {
  const session = await storage.getSession();
  session.set("accessToken", token);
  session.set("user", { id, email: "buyer@example.test" });
  return (await storage.commitSession(session)).split(";")[0];
}
const Cookie = await signedIn(1);

const refuse = (status, code) => (_body, res) => {
  json(res, { statusCode: status, code }, status);
  return true;
};
/** Holds the first page of a photo until `release` */
function hold() {
  const asked = Promise.withResolvers();
  const released = Promise.withResolvers();
  return {
    asked: asked.promise,
    release: released.resolve,
    answer(_body, res) {
      asked.resolve();
      released.promise.then(() =>
        json(res, {
          products: range(1, 3),
          cursor: null,
          totalEstimate: 3,
          totalIsCapped: false,
          degraded: false,
          mode: "vector",
        }),
      );
      return true;
    },
  };
}

test("photo and similar web routes", { timeout: 60000 }, async (t) => {
  const { origin, calls, control } = await startStack(t, semantic);
  const send = (
    body = PNG,
    { type = "image/png", query = "", cookie = Cookie, ...rest } = {},
  ) =>
    fetch(`${origin}/photo-search${query}`, {
      method: "POST",
      headers: { "Content-Type": type, Cookie: cookie },
      body,
      ...rest,
    });
  t.beforeEach(() => {
    calls.search.length = calls.product.length = 0;
    control.answer = null;
  });

  await t.test("sends the photo and hides the scores", async () => {
    const page = await (await send(PNG, { query: "?category=Sports" })).json();
    assert.deepEqual(calls.search, [
      {
        image: { size: PNG.length, type: "image/png" },
        categories: ["Sports"],
      },
    ]);
    assert.deepEqual(Object.keys(page).sort(), [
      "degraded",
      "fallback",
      "mode",
      "next",
      "products",
      "total",
      "totalIsCapped",
    ]);
    assert.deepEqual([page.mode, page.next], ["vector", { cursor: "12" }]);
  });
  await t.test(
    "normalizes search words before adding them to the upload",
    async () => {
      const query = `?category=Sports&search=+%00${"x".repeat(210)}`;
      assert.equal((await send(PNG, { query, cookie: "" })).status, 401);
      assert.equal((await send(PNG, { query })).status, 200);
      assert.equal((await send(PNG, { query: "?search=+%00+" })).status, 200);
      const image = { size: PNG.length, type: "image/png" };
      assert.deepEqual(calls.search, [
        { image, categories: ["Sports"], q: "x".repeat(200) },
        { image },
      ]);
    },
  );

  await t.test("a photo needs a session, similar products don't", async () => {
    assert.equal((await send(PNG, { cookie: "" })).status, 401);
    const probe = (headers) => fetch(`${origin}/photo-search`, { headers });
    assert.equal((await probe({})).status, 401);
    assert.equal((await probe({ Cookie })).status, 204);
    const missing = await signedIn(undefined);
    assert.equal((await probe({ Cookie: missing })).status, 401);
    assert.equal((await send(PNG, { cookie: missing })).status, 401);
    assert.equal(calls.search.length, 0);
    const similar = await fetch(`${origin}/catalog-search?similar=7`);
    assert.equal(similar.status, 200);
  });
  await t.test("the size limit is exact", async () => {
    assert.equal((await send(Buffer.alloc(MAX_BYTES))).status, 200);
    assert.equal(calls.search[0].image.size, MAX_BYTES);
    const larger = Buffer.alloc(MAX_BYTES + 1);
    assert.equal((await send(larger)).status, 413);
    // Without a Content-Length
    const stream = new Blob([larger]).stream();
    assert.equal((await send(stream, { duplex: "half" })).status, 413);
    assert.equal(calls.search.length, 1);
  });
  await t.test("forms of other sites stop here", async () => {
    for (const type of [
      "text/plain",
      "multipart/form-data; boundary=x",
      "application/x-www-form-urlencoded",
      "image/gif",
    ])
      assert.equal((await send(PNG, { type })).status, 415);
    assert.equal(calls.search.length, 0);
  });
  await t.test("keeps the refusals, the rest is an outage", async () => {
    for (const [status, code, expected] of [
      [413, "IMAGE_TOO_LARGE", 413],
      [415, "UNSUPPORTED_IMAGE", 415],
      [422, "INVALID_IMAGE", 422],
      [503, "SEARCH_UNAVAILABLE", 503],
      [404, undefined, 503],
      [200, undefined, 503],
    ]) {
      control.answer = refuse(status, code);
      assert.equal((await send()).status, expected);
    }
    assert.equal(calls.product.length, 0, "there is no fallback");
  });
  await t.test("a third search at once is told to wait", async () => {
    const { answer, release } = hold();
    let asked = 0;
    const both = Promise.withResolvers();
    control.answer = (body, res) => {
      if (++asked === 2) both.resolve();
      return answer(body, res);
    };
    const first = [send(), send(PNG, { cookie: await signedIn(2) })];
    await both.promise;
    assert.equal((await send(PNG, { cookie: await signedIn(3) })).status, 429);
    release();
    for (const response of await Promise.all(first))
      assert.equal(response.status, 200);
    control.answer = null;
    assert.equal((await send()).status, 200);
  });
  await t.test("leaving cancels the search", async () => {
    const received = Promise.withResolvers();
    const closed = Promise.withResolvers();
    control.answer = (_body, res) => {
      res.once("close", closed.resolve);
      received.resolve();
      return true;
    };
    const controller = new AbortController();
    const request = send(PNG, { signal: controller.signal });
    await received.promise;
    controller.abort();
    await assert.rejects(request);
    await closed.promise;
  });
  await t.test("similar products", async () => {
    const get = (query) => fetch(`${origin}/catalog-search?${query}`);
    const page = await (await get("similar=7&category=Sports")).json();
    assert.deepEqual(calls.search, [{ similar: 7, categories: ["Sports"] }]);
    assert.equal(page.mode, "vector");
    for (const [status, code, expected] of [
      [404, "PRODUCT_NOT_FOUND", 404],
      [409, "PRODUCT_NOT_INDEXED", 409],
      [503, "SEARCH_UNAVAILABLE", 503],
    ]) {
      control.answer = refuse(status, code);
      assert.equal((await get("similar=7")).status, expected);
    }
    assert.equal((await get("similar=x")).status, 400);
    assert.equal((await get("similar=2147483648")).status, 400);
    assert.equal(calls.product.length, 0);
  });
});

test("photo upload slots by account", { timeout: 15000 }, async (t) => {
  const search = await listen(t, (req, res) => {
    req.resume();
    json(res, {
      products: range(1, 3),
      cursor: null,
      totalEstimate: 3,
      totalIsCapped: false,
      degraded: false,
      mode: "vector",
    });
  });
  Object.assign(process.env, {
    ...semantic,
    NODE_ENV: "development",
    SESSION_SECRET: "test-secret",
    STRIPE_PUBLISHABLE_KEY: "pk_test_disabled",
    AUTH_API_URL: "http://127.0.0.1:1",
    ORDER_API_URL: "http://127.0.0.1:1",
    PRODUCT_API_URL: "http://127.0.0.1:1",
    SEARCH_API_URL: search,
  });
  const { createRequestHandler } = await import("react-router");
  const build = await import("./build/server/index.js");
  const handle = createRequestHandler(build, "production");
  const send = async (
    body,
    cookie = Cookie,
    signal = undefined,
    address = "192.0.2.1",
  ) => {
    const { status } = await handle(
      new Request("http://localhost/photo-search", {
        method: "POST",
        headers: {
          "Content-Type": "image/png",
          Cookie: cookie,
          "X-Forwarded-For": address,
          "CF-Connecting-IP": address,
        },
        body,
        signal,
        duplex: "half",
      }),
    );
    return status;
  };
  async function stall(cookie, signal) {
    const started = Promise.withResolvers();
    let cancelled = false;
    const result = send(
      new ReadableStream(
        {
          pull: () => started.resolve(),
          cancel: () => {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      ),
      cookie,
      signal,
    );
    await started.promise;
    return { result, cancelled: () => cancelled };
  }

  const controller = new AbortController();
  const first = await stall(Cookie, controller.signal);
  try {
    assert.equal(
      await send(PNG, await signedIn(1, "renewed"), undefined, "192.0.2.2"),
      429,
    );
    assert.equal(await send(PNG, await signedIn(2)), 200);
  } finally {
    controller.abort();
  }
  // The disconnected client cannot receive a response. Check the stream and slot.
  await first.result;
  assert.ok(first.cancelled());
  assert.equal(await send(PNG), 200);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = await Promise.all(
    Array.from({ length: 8 }, async (_, i) => stall(await signedIn(i + 1))),
  );
  assert.equal(await send(PNG, await signedIn(9)), 429);
  t.mock.timers.tick(60000);
  assert.deepEqual(
    await Promise.all(stalled.map((s) => s.result)),
    Array(8).fill(503),
  );
  assert.ok(stalled.every((upload) => upload.cancelled()));
  t.mock.timers.reset();
  assert.equal(await send(PNG), 200);
});

test("photo search pages", { timeout: 120000 }, async (t) => {
  const { origin, calls, control } = await startStack(t, semantic);
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  t.after(() => browser.close());

  async function visit(url, width = 1440, signedIn = true) {
    calls.search.length = calls.product.length = 0;
    control.answer = null;
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch: width < 768,
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    if (signedIn) {
      const value = Cookie.slice("__auth=".length);
      await page
        .context()
        .addCookies([{ name: "__auth", value, url: origin, httpOnly: true }]);
    }
    await page.goto(origin + url, { waitUntil: "networkidle" });
    const button = (name) => page.getByRole("button", { name });
    return {
      page,
      button,
      heading: page.getByRole("heading", { level: 1 }),
      preview: page.getByRole("img", { name: "Your photo" }),
      async pick(file = photo, name = "Search by photo") {
        const chooser = page.waitForEvent("filechooser");
        await button(name).focus();
        await page.keyboard.press("Enter");
        await (await chooser).setFiles(file);
      },
      results: (count) =>
        page.waitForFunction(
          (n) => document.querySelectorAll("article").length === n,
          count,
        ),
      focused: (text) =>
        page.waitForFunction(
          (expected) => document.activeElement?.textContent === expected,
          text,
        ),
    };
  }
  const images = () => calls.search.filter(({ image }) => image);

  await t.test("searches with the keyboard and shows the photo", async () => {
    const view = await visit("/marketplace?category=Sports");
    const { page, pick, preview, results, button, focused } = view;
    const { asked, answer, release } = hold();
    const file = path.join(
      await mkdtemp(path.join(tmpdir(), "photo-")),
      "a.png",
    );
    t.after(() => rm(path.dirname(file), { recursive: true }));
    await writeFile(file, PNG);
    control.answer = answer;
    // From the disk: the browser reads the others from memory
    await pick(file);
    await asked;
    await page.getByText("Comparing your photo with the catalog").waitFor();
    await focused("Results for your photo");
    assert.ok(await preview.evaluate((img) => img.naturalWidth > 0));
    release();
    await results(3);
    assert.deepEqual(images(), [
      {
        image: { size: PNG.length, type: "image/png" },
        categories: ["Sports"],
      },
    ]);
    assert.equal(await page.getByText("3 items").count(), 0);

    // Coming back doesn't send it again
    await page.getByRole("link", { name: "Result 1" }).first().click();
    await page.waitForURL(/\/product\/1$/);
    await page.goBack();
    await results(3);
    assert.equal(images().length, 1);

    control.answer = null;
    await button("Remove photo").click();
    await page.waitForURL(`${origin}/marketplace?category=Sports`);
    await results(12);
    await focused("Sports");
    assert.equal(await preview.count(), 0);

    // Nor do its results stay behind
    await page.goBack();
    await page.getByText("Your photo isn’t kept").waitFor();
    assert.equal(await page.locator("article").count(), 0);
    await page.close();
  });

  for (const width of [390, 1440]) {
    await t.test(
      `${width}px combines header words and photo, retries and refines`,
      async () => {
        const { page, pick, results, button, focused } = await visit(
          "/marketplace?category=Sports",
          width,
        );
        if (width < 768) await button("Open search").tap();
        await page
          .getByRole("searchbox", { name: "Search products" })
          .fill(" blue ");
        control.answer = (body, res) => {
          if (!body.image) return false;
          json(res, {
            products: range(1, 2),
            cursor: null,
            totalEstimate: 2,
            degraded: true,
            mode: "lexical",
          });
          return true;
        };
        await pick();
        await page
          .getByText("Showing results for your words only", { exact: false })
          .waitFor();
        await focused("Results for your photo and “blue”");
        const id = new URL(page.url()).searchParams.get("photo");
        assert.ok(id);
        assert.deepEqual(
          images().map(({ q }) => q),
          ["blue"],
        );
        assert.deepEqual(images()[0].categories, ["Sports"]);
        control.answer = null;
        await button("Try again").click();
        await results(12);
        await button("Show more products").click();
        await results(24);
        assert.deepEqual(
          images().map(({ q }) => q),
          ["blue", "blue"],
        );
        assert.deepEqual(calls.search.at(-1), { cursor: "12" });

        const words = page.getByRole("searchbox", {
          name: "Refine your photo search",
        });
        await words.fill("verde");
        await button("Refine results").click();
        await focused("Results for your photo and “verde”");
        await results(12);
        assert.equal(new URL(page.url()).searchParams.get("photo"), id);
        assert.equal(images().at(-1).q, "verde");
        assert.deepEqual(images().at(-1).categories, ["Sports"]);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );

        await pick(photo, "Change photo");
        await page.waitForURL((url) => url.searchParams.get("photo") !== id);
        await results(12);
        assert.equal(images().length, 4);
        assert.equal(images().at(-1).q, "verde");
        await button("Remove photo").click();
        await focused("Results for “verde”");
        assert.deepEqual(calls.search.at(-1), {
          q: "verde",
          categories: ["Sports"],
        });
        await page.close();
      },
    );
  }

  await t.test("a replaced photo takes its results with it", async () => {
    const { page, pick, preview } = await visit("/product/7");
    const best = page.getByText("Showing the best 12 matches");
    const asksAgain = page.getByText("Your photo isn’t kept");
    await pick();
    await best.waitFor();
    const first = page.url();
    await pick({ ...photo, name: "other.png" }, "Change photo");
    await page.waitForURL((url) => url.href !== first);
    await best.waitFor();
    await page.goBack();
    await asksAgain.waitFor();

    // Also while another page loads
    const asked = Promise.withResolvers();
    const released = Promise.withResolvers();
    await page.route(/\.data/, async (route) => {
      asked.resolve();
      await released.promise;
      await route.continue();
    });
    await page.evaluate(() => history.back());
    await asked.promise;
    assert.ok(await asksAgain.isVisible());
    assert.equal(await page.locator("article").count(), 0);
    assert.equal(await preview.count(), 0);
    released.resolve();
    await page.getByRole("heading", { name: "Result 7" }).waitFor();
    await page.close();
  });

  await t.test("pages, sorts and survives an expired list", async () => {
    const { page, pick, results, button } = await visit("/marketplace");
    await pick();
    await results(12);
    await page.getByText("Showing the best 12 matches").waitFor();
    let expired = false;
    control.answer = (body, res) => {
      if (!body.cursor || expired) return false;
      expired = true;
      return refuse(410, "SEARCH_EXPIRED")(body, res);
    };
    await button("Show more products").click();
    await results(24);
    assert.equal(images().length, 2, "the photo is sent again");
    await page.getByLabel("Sort loaded products").selectOption("asc");
    await page.waitForURL(/sort=asc/);
    assert.equal(images().length, 2, "sorting must not search again");
    await page.close();
  });

  await t.test("a reload asks for the photo again", async () => {
    const { page, pick, results, button } = await visit("/marketplace");
    await pick();
    // The catalog also has 12 products
    await page.getByText("Showing the best 12 matches").waitFor();
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("Your photo isn’t kept").waitFor();
    assert.equal(await page.locator("article").count(), 0);
    assert.equal(await page.getByText("No products found").count(), 0);
    await pick(photo, "Choose a photo");
    await results(12);
    assert.equal(await button("Change photo").count(), 1);
    await page.close();
  });

  await t.test("files that can't be searched aren't sent", async () => {
    const view = await visit("/marketplace");
    const { page, pick, results, button } = view;
    await pick({ ...photo, name: "a.gif", mimeType: "image/gif" });
    await page
      .getByRole("alert")
      .getByText("Use a JPEG, PNG or WebP")
      .waitFor();
    assert.equal(await button("Try again").count(), 0);
    await pick(
      { ...photo, buffer: Buffer.concat([PNG, Buffer.alloc(MAX_BYTES)]) },
      "Change photo",
    );
    await page.getByRole("alert").getByText("up to 10 MB").waitFor();
    assert.equal(await view.preview.count(), 0, "it may be too much to decode");
    assert.equal(images().length, 0);
    control.answer = refuse(422, "INVALID_IMAGE");
    await pick(photo, "Change photo");
    await page.getByRole("alert").getByText("can’t be read").waitFor();
    assert.equal(await button("Try again").count(), 0);
    control.answer = null;
    await pick(photo, "Change photo");
    await results(12);
    assert.equal(await page.getByRole("alert").count(), 0);
    await page.close();
  });

  await t.test("an outage can be retried and shows no catalog", async () => {
    const { page, pick, results, button } = await visit("/marketplace");
    control.answer = down;
    await pick();
    await page
      .getByRole("alert")
      .getByText("Image search is unavailable right now.")
      .waitFor();
    assert.equal(await page.locator("article").count(), 0);
    control.answer = null;
    await button("Try again").click();
    await results(12);
    await page.close();
  });

  await t.test("a photo without matches in a category", async () => {
    const { page, pick, results, button } = await visit(
      "/marketplace?category=Sports",
    );
    control.answer = (body, res) => {
      if (!body.categories) return false;
      json(res, {
        products: [],
        cursor: null,
        totalEstimate: 0,
        totalIsCapped: false,
        degraded: false,
        mode: "vector",
      });
      return true;
    };
    await pick();
    await page.getByText("No products found").waitFor();
    await button("Search all categories").click();
    await results(12);
    await page.close();
  });

  await t.test("the mobile panel closes and shows the results", async () => {
    const view = await visit("/product/1", 390);
    const { page, pick, results, button, focused } = view;
    await button("Open search").tap();
    await pick();
    await page.waitForURL(/\/marketplace\?photo=/);
    await page.locator("[data-mobile-search]").waitFor({ state: "hidden" });
    await results(12);
    await focused("Results for your photo");
    await page.close();
  });

  await t.test("similar products from the product page", async () => {
    const { page, heading, results, button } = await visit("/product/7");
    await page.getByRole("link", { name: "Find similar products" }).click();
    await results(12);
    assert.equal(await heading.textContent(), "Similar to Result 7");
    assert.deepEqual(calls.search, [{ similar: 7 }]);
    await button("Show more products").click();
    await results(24);
    assert.deepEqual(calls.search.at(-1), { cursor: "12" });
    await page.getByRole("link", { name: "Back to Result 7" }).click();
    await page.waitForURL(/\/product\/7$/);
    await page.close();
  });

  await t.test("a product without similar ones says so", async () => {
    const { page } = await visit("/product/7");
    control.answer = (_body, res) => {
      json(res, {
        products: [],
        cursor: null,
        totalEstimate: 0,
        totalIsCapped: false,
        degraded: false,
        mode: "vector",
      });
      return true;
    };
    await page.getByRole("link", { name: "Find similar products" }).click();
    await page.getByText("No similar products found").waitFor();
    assert.equal(await page.getByText("You may also like").count(), 0);
    await page.getByRole("link", { name: "View all products" }).waitFor();
    await page.close();
  });

  await t.test(
    "a refusal replaces the similar products of a past visit",
    async () => {
      const { page, results } = await visit("/marketplace?similar=7");
      await results(12);
      await page.getByRole("link", { name: "Back to Result 7" }).click();
      await page.waitForURL(/\/product\/7$/);
      control.answer = refuse(409, "PRODUCT_NOT_INDEXED");
      await page.goBack();
      await page.getByText("isn’t ready to compare yet").waitFor();
      assert.equal(await page.locator("article").count(), 0);
      assert.equal(await page.getByText("Show more products").count(), 0);
      await page.close();
    },
  );

  await t.test(
    "an open tab forgets the photo once the flag is off",
    async (t) => {
      const { page, pick, results, button, preview } =
        await visit("/marketplace");
      await pick();
      await results(12);
      await page.getByText("Showing the best 12 matches").waitFor();
      const off = await startStack(t);
      await page.route(/\.data/, async (route) => {
        const url = route.request().url().replace(origin, off.origin);
        await route.fulfill({ response: await route.fetch({ url }) });
      });
      await page.getByLabel("Sort loaded products").selectOption("asc");
      await page.getByText("Image search is unavailable right now.").waitFor();
      assert.equal(await page.locator("article").count(), 0);
      assert.equal(await preview.count(), 0);
      assert.equal(await button("Show more products").count(), 0);
      await page.close();
    },
  );

  await t.test(
    "an expired list doesn't send the photo once the flag is off",
    async (t) => {
      const { page, pick, results, button, preview } =
        await visit("/marketplace");
      await pick();
      await results(12);
      await page.getByText("Showing the best 12 matches").waitFor();
      const off = await startStack(t);
      const uploads = [];
      await page.route(/\.data|\/photo-search/, async (route) => {
        const request = route.request();
        if (request.method() === "POST") uploads.push(request.url());
        const url = request.url().replace(origin, off.origin);
        await route.fulfill({ response: await route.fetch({ url }) });
      });
      control.answer = refuse(410, "SEARCH_EXPIRED");
      await button("Show more products").click();
      await page.getByText("Image search is unavailable right now.").waitFor();
      await preview.waitFor({ state: "detached" });
      assert.deepEqual(uploads, []);
      assert.equal(images().length, 1);
      assert.equal(await page.locator("article").count(), 0);
      assert.equal(await button("Show more products").count(), 0);
      await page.close();
    },
  );

  for (const width of [390, 1440])
    await t.test(`${width}px asks a visitor to log in first`, async () => {
      const { page, button } = await visit("/marketplace", width, false);
      if (width < 768) await button("Open search").click();
      const login = page
        .getByRole("link", { name: "Log in to search by photo" })
        .filter({ visible: true });
      const opened = page.waitForRequest(`${origin}/login`);
      await login.click();
      assert.equal((await opened).resourceType(), "document");
      assert.equal(images().length, 0);
      await page.close();
    });

  await t.test("signing out in another tab forgets the photo", async () => {
    const { page, pick, results, preview } = await visit("/marketplace");
    await pick();
    await results(12);
    await preview.waitFor();
    // It shares the cookies, like another tab
    await page.context().request.get(`${origin}/logout`);
    // Headless tabs are always visible, so only the event is missing
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.getByText("Your photo isn’t kept").waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(await page.locator("article").count(), 0);
    await page.close();
  });

  await t.test("a login page of a proxy doesn't get the photo", async () => {
    const { page, pick } = await visit("/marketplace");
    await page.route(/\/photo-search/, (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>Log in</h1>" }),
    );
    const uploads = [];
    page.on("request", (request) => {
      if (request.method() === "POST") uploads.push(request.url());
    });
    await pick();
    await page.getByText("Image search is unavailable right now.").waitFor();
    assert.deepEqual(uploads, []);
    await page.close();
  });

  await t.test("signing out forgets the photo", async () => {
    const { page, pick, results, button, preview } =
      await visit("/marketplace");
    await page.goto(`${origin}/marketplace`, { waitUntil: "networkidle" });
    await pick();
    await results(12);
    await page.getByText("Showing the best 12 matches").waitFor();
    await button("Account").click();
    await page.evaluate(() => {
      window.sameDocument = true;
    });
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/);
    await page.goBack();
    await page.getByText("Your photo isn’t kept").waitFor();
    assert.ok(await page.evaluate(() => window.sameDocument));
    assert.equal(await preview.count(), 0);
    assert.equal(await page.locator("article").count(), 0);
    assert.equal(images().length, 1);
    await page.close();
  });

  await t.test("a refused replacement is never previewed", async () => {
    const { page, pick, results, preview } = await visit("/marketplace");
    await pick();
    await results(12);
    await preview.waitFor();
    const asked = Promise.withResolvers();
    const released = Promise.withResolvers();
    await page.route(/\.data/, async (route) => {
      asked.resolve();
      await released.promise;
      await route.continue();
    });
    await pick(
      { ...photo, buffer: Buffer.concat([PNG, Buffer.alloc(MAX_BYTES)]) },
      "Change photo",
    );
    await asked.promise;
    assert.equal(await preview.count(), 0);
    released.resolve();
    await page.getByRole("alert").getByText("up to 10 MB").waitFor();
    assert.equal(await preview.count(), 0);
    await page.close();
  });

  await t.test(
    "an expired similar list that is refused goes away",
    async () => {
      const { page, results, button } = await visit("/marketplace?similar=7");
      await results(12);
      control.answer = (body, res) =>
        body.cursor
          ? refuse(410, "SEARCH_EXPIRED")(body, res)
          : refuse(409, "PRODUCT_NOT_INDEXED")(body, res);
      await button("Show more products").click();
      await page.getByText("isn’t ready to compare yet").waitFor();
      assert.equal(await page.locator("article").count(), 0);
      assert.equal(await button("Show more products").count(), 0);

      // Nor does it come back while it is asked for again
      const { asked, answer, release } = hold();
      control.answer = answer;
      await button("Try again").click();
      await asked;
      await page.getByText("Loading products").waitFor();
      assert.equal(await page.locator("article").count(), 0);
      release();
      await results(3);
      await page.close();
    },
  );

  await t.test("a product that can't be compared says why", async () => {
    const { page, results, button } = await visit("/marketplace");
    control.answer = refuse(404, "PRODUCT_NOT_FOUND");
    await page.goto(`${origin}/marketplace?similar=7`);
    await page.getByText("This product is no longer available.").waitFor();
    assert.equal(await button("Try again").count(), 0);
    control.answer = refuse(409, "PRODUCT_NOT_INDEXED");
    await page.goto(`${origin}/marketplace?similar=7`, {
      waitUntil: "networkidle",
    });
    await page.getByText("isn’t ready to compare yet").waitFor();
    control.answer = null;
    await button("Try again").click();
    await results(12);
    await page.close();
  });

  for (const width of [390, 1440])
    await t.test(`fits ${width}px`, async () => {
      const { page, pick, results, button } = await visit("/product/7", width);
      const fits = async () =>
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      await fits();
      if (width < 768) await button("Open search").tap();
      await fits();
      await pick();
      await results(12);
      await fits();
      await page.goto(`${origin}/marketplace?similar=7`);
      await results(12);
      await fits();
      await page.close();
    });
});

test("without semantic search", { timeout: 60000 }, async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  t.after(() => browser.close());

  async function hidden(origin) {
    const page = await browser.newPage();
    await page.goto(`${origin}/product/7`, { waitUntil: "networkidle" });
    assert.equal(await page.getByRole("searchbox").count(), 1);
    assert.equal(
      await page.locator("[aria-label='Search by photo']").count(),
      0,
    );
    assert.equal(await page.getByText("Find similar products").count(), 0);
    await page.goto(`${origin}/marketplace?photo=1`);
    await page.getByText("Image search is unavailable right now.").waitFor();
    await page.goto(`${origin}/marketplace?similar=7`);
    await page.getByText("Similar products are unavailable").waitFor();
    const response = await fetch(`${origin}/photo-search`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: PNG,
    });
    assert.equal(response.status, 404);
  }

  await t.test("the flag is off", async (t) => {
    const { origin, calls } = await startStack(t);
    await hidden(origin);
    assert.equal(calls.search.length, 0);
  });
  await t.test("search isn't configured", async (t) => {
    const product = await listen(t, (_req, res) =>
      json(res, {
        products: [],
        total: 0,
        id: 7,
        name: "x",
        estimatedPrice: 1,
      }),
    );
    await hidden(await startWeb(t, product, semantic));
  });
});
