// Build web first. These checks use only the local app and fixture API.
import assert from "node:assert/strict";
import test from "node:test";
import { createCookieSessionStorage } from "react-router";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen, range } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

const settings = {
  STORE_NAME: "Oak & Elm",
  STORE_LOGO_PATH: "/buyer-180.png",
  STORE_SUPPORT_EMAIL: "hello@store.example",
  STORE_GITHUB_URL: "https://github.com/example",
};
const support = `mailto:${settings.STORE_SUPPORT_EMAIL}`;

async function signIn(page, origin, token) {
  const storage = createCookieSessionStorage({
    cookie: { name: "__auth", secrets: ["test-secret"] },
  });
  const session = await storage.getSession();
  session.set("user", { id: 1, email: "buyer@example.test" });
  session.set("accessToken", token);
  const cookie = await storage.commitSession(session);
  await page.context().addCookies([
    {
      name: "__auth",
      value: cookie.split(";")[0].slice("__auth=".length),
      url: origin,
    },
  ]);
}

test("store navigation, support and email links resolve and reflect account access", async (t) => {
  const api = await listen(t, (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/product/categories") return json(res, []);
    if (path === "/product")
      return json(res, { products: range(1, 2), total: 2 });
    if (path === "/order/orders/admin/access" && req.method === "HEAD") {
      const token = req.headers.authorization;
      return res
        .writeHead(
          token === "Bearer admin" ? 204 : token === "Bearer buyer" ? 403 : 503,
        )
        .end();
    }
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api, (url) => ({
    ...settings,
    STORE_ORIGIN: url,
  }));
  const browser = await launchSearchBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("**/*", (route) =>
    [origin, api].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  const destinations = new Set();
  async function collect(selector = "a[href]") {
    const links = await page
      .locator(selector)
      .evaluateAll((nodes) => nodes.map((a) => a.href));
    for (const href of links) {
      if (href === support || href === settings.STORE_GITHUB_URL) continue;
      const url = new URL(href);
      assert.equal(url.origin, origin, href);
      assert.equal(url.searchParams.has("tab"), false, href);
      destinations.add(url.pathname);
    }
    return links;
  }

  const installed = await fetch(`${origin}/manifest.webmanifest`);
  assert.match(
    installed.headers.get("content-type"),
    /^application\/manifest\+json/,
  );
  const { name, short_name } = await installed.json();
  assert.deepEqual([name, short_name], Array(2).fill(settings.STORE_NAME));

  const missing = await page.goto(`${origin}/missing`);
  assert.equal(missing.status(), 404);
  assert.equal(await page.locator('a[href="/admin"]').count(), 0);
  assert.equal(
    await page.locator("header img").getAttribute("src"),
    settings.STORE_LOGO_PATH,
  );
  assert.ok((await collect()).includes(support));
  assert.equal(await page.locator('main a[href="/marketplace"]').count(), 1);
  for (const path of ["/privacy", "/terms"]) {
    await page.goto(origin + path);
    assert.ok((await page.title()).includes(settings.STORE_NAME));
    assert.ok(
      (await page.locator("main").innerText()).includes(settings.STORE_NAME),
    );
    assert.ok((await collect("main a")).includes(support));
  }
  for (const template of [
    "auth_login",
    "order_success",
    "order_cancelled",
    "order_failed",
    "order_refunded",
  ]) {
    await page.goto(`${origin}/email/${template}`);
    assert.ok(
      (await page.locator("body").innerText()).includes(settings.STORE_NAME),
    );
    assert.equal(
      await page.locator("img").first().getAttribute("src"),
      origin + settings.STORE_LOGO_PATH,
    );
    assert.ok(
      await page
        .locator("img")
        .first()
        .evaluate((img) => img.naturalWidth > 0),
    );
    const links = await collect();
    assert.ok(links.includes(settings.STORE_GITHUB_URL));
    assert.ok(links.includes(support));
  }

  for (const user of ["buyer", "admin", "unknown"]) {
    await signIn(page, origin, user);
    const access = page.waitForResponse(`${origin}/admin-access`);
    await page.goto(`${origin}/marketplace`);
    await (await access).finished();
    await page.getByRole("button", { name: "Account" }).click();
    await page.locator('header a[href="/orders"]').waitFor();
    const links = await collect("header a, footer a");
    assert.ok(links.includes(settings.STORE_GITHUB_URL));
    for (const region of ["header", "footer"]) {
      const admin = page.locator(`${region} a[href="/admin"]`);
      if (user === "admin") await admin.waitFor();
      assert.equal(await admin.count(), user === "admin" ? 1 : 0);
    }
  }
  for (const path of destinations) {
    // Protected pages redirect a fresh guest to login. A catch-all returns 404.
    const result = await fetch(origin + path, { redirect: "manual" });
    assert.ok(
      result.ok || result.status === 302,
      `${path} returned ${result.status}`,
    );
    await result.body?.cancel();
  }
});

test("a stalled Order service doesn't hold the store for signed-in buyers", async (t) => {
  let checks = 0;
  const api = await listen(t, (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    // Order accepts the connection and never answers.
    if (path.startsWith("/order/")) {
      checks++;
      return;
    }
    if (path === "/product/categories") return json(res, []);
    if (path === "/product")
      return json(res, { products: range(1, 2), total: 2 });
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api);
  const browser = await launchSearchBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("**/*", (route) =>
    [origin, api].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort(),
  );
  await signIn(page, origin, "buyer");
  const cookie = (await page.context().cookies(origin))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const response = await fetch(`${origin}/marketplace`, {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(checks, 0, "the page asked Order before it finished");

  const access = page.waitForResponse(`${origin}/admin-access`);
  await page.goto(`${origin}/marketplace`);
  await page.getByRole("button", { name: "Account" }).click();
  await page.locator('header a[href="/orders"]').waitFor();
  assert.deepEqual(await (await access).json(), { isAdmin: false });
  assert.equal(checks, 1);
  assert.equal(await page.locator('a[href="/admin"]').count(), 0);
});

test("empty public settings hide optional links instead of sending visitors elsewhere", async (t) => {
  const api = await listen(t, (_, res) => json(res, {}, 404));
  const origin = await startWeb(t, api);
  const response = await fetch(`${origin}/email/auth_login`);
  assert.equal(response.status, 200);
  const email = await response.text();
  assert.match(email, /ProjectX/);
  assert.doesNotMatch(email, /<a\s|<img\s/);
  const missing = await fetch(`${origin}/missing`);
  assert.equal(missing.status, 404);
  const html = await missing.text();
  assert.doesNotMatch(html, /<a\s[^>]*href="(?:https?:|mailto:|\/admin)/);
});
