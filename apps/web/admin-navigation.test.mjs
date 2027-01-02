// Build web first. The API fixture never connects to Stripe.
import assert from "node:assert/strict";
import test from "node:test";
import { createCookieSessionStorage } from "react-router";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

const user = { id: 1, email: "buyer@example.test" };
async function authCookie(origin) {
  const storage = createCookieSessionStorage({
    cookie: { name: "__auth", secrets: ["test-secret"] },
  });
  const session = await storage.getSession();
  const exp = Math.floor(Date.now() / 1000) + 3600;
  session.set(
    "accessToken",
    `test.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.fixture`,
  );
  session.set("user", user);
  const value = (await storage.commitSession(session))
    .split(";")[0]
    .slice("__auth=".length);
  return { name: "__auth", value, url: origin };
}

test("admin sections are reachable by keyboard across breakpoints", async (t) => {
  const api = await listen(t, (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    const orders = "/order/orders/admin";
    if (pathname === "/auth/user") return json(res, user);
    if (pathname === `${orders}/stats`)
      return json(res, {
        totalRevenue: 0,
        averageOrderValue: 0,
        totalCustomers: 0,
        completedOrders: 0,
        dailySales: [],
        orderCounts: {},
      });
    if (pathname === `${orders}/list`)
      return json(res, { total: 0, limit: 10, page: 1, orders: [] });
    if (pathname === `${orders}/counts`)
      return json(res, { total: 0, pending: 0, inProduction: 0, completed: 0 });
    if (pathname === "/order/customers/admin")
      return json(res, {
        total: 1,
        limit: 10,
        customers: [
          {
            id: 4,
            email: "maya@example.test",
            firstName: "Maya",
            lastName: "Chen",
            orderCount: 2,
            lastOrderAt: "2026-01-21T00:00:00Z",
          },
        ],
      });
    if (pathname === "/product/admin/products")
      return json(res, { total: 0, limit: 20, products: [] });
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api);
  const browser = await launchSearchBrowser(t);
  for (const width of [390, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(6000);
    await page.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    );
    await page.context().addCookies([await authCookie(origin)]);
    await page.goto(`${origin}/admin`, { waitUntil: "networkidle" });
    const nav = page.getByRole("navigation", { name: "Administration" });
    for (const label of ["Dashboard", "Products", "Orders", "Customers"]) {
      const link = nav.getByRole("link", { name: label });
      if (label !== "Dashboard") await link.press("Enter");
      await nav
        .locator('[aria-current="page"]')
        .filter({ hasText: label })
        .waitFor();
      await page.locator("main h1").waitFor();
      assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        label,
      );
    }
    assert.equal(
      await page
        .getByRole("link", { name: "View storefront" })
        .getAttribute("href"),
      "/",
    );
    if (process.env.NAV_EVIDENCE)
      await page.screenshot({
        path: `${process.env.NAV_EVIDENCE}/customers-${width}.png`,
      });
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await page.locator('html[data-theme="dark"]').waitFor();
    await page.reload();
    await page.locator('html[data-theme="dark"]').waitFor();
    await page.close();
  }
});
