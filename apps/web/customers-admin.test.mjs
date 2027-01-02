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

test("admin searches customers, restores pagination and opens their order history", async (t) => {
  const browser = await launchSearchBrowser(t);
  const createdAt = "2026-10-12T12:00:00Z";
  const customer = {
    id: 4,
    firstName: "Maya",
    lastName: "Chen",
    email: "maya@example.test",
    createdAt,
  };
  const api = await listen(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname === "/auth/user") return json(res, user);
    if (pathname === "/product/categories") return json(res, []);
    if (pathname === "/order/orders/admin/access") {
      res.writeHead(204);
      return res.end();
    }
    const path = "/order/customers/admin";
    if (
      pathname.startsWith(path) &&
      !req.headers.authorization?.startsWith("Bearer ")
    )
      return json(res, {}, 403);
    const next = searchParams.get("page") === "2";
    if (pathname === path) {
      const search = searchParams.get("search");
      if (search === "denied") return json(res, {}, 403);
      if (search === "missing")
        return json(res, { total: 0, limit: 10, customers: [] });
      return json(res, {
        total: 2,
        limit: 1,
        customers: [
          {
            ...customer,
            firstName: next && search === "Chen" ? "Maya" : "Leo",
            orderCount: 2,
            lastOrderAt: createdAt,
          },
        ],
      });
    }
    if (pathname === `${path}/4`)
      return json(res, {
        customer,
        total: 2,
        limit: 1,
        orders: [
          { id: next ? 7 : 8, status: "Confirmed", createdAt, totalPrice: 54 },
        ],
      });
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api);
  for (const width of [390, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 950 } });
    page.setDefaultTimeout(6000);
    await page.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    );
    await page.context().addCookies([await authCookie(origin)]);
    const check = async (step) => {
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        step,
      );
      if (process.env.CUSTOMER_EVIDENCE)
        await page.screenshot({
          path: `${process.env.CUSTOMER_EVIDENCE}/${step}-${width}.png`,
          fullPage: true,
        });
    };
    for (const theme of ["light", "dark"]) {
      await page
        .context()
        .addCookies([{ name: "theme", value: theme, url: origin }]);
      const response = await page.goto(`${origin}/admin/customers`, {
        waitUntil: "networkidle",
      });
      assert.equal(response.status(), 200);
      assert.match(response.headers()["cache-control"], /no-store/);
      await page.getByText("Leo Chen").waitFor();
      await check(theme);
      await page.getByLabel("Search customers by name or email").fill("Chen");
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await page.waitForURL(/search=Chen/);
      await page.getByRole("link", { name: "Next", exact: true }).click();
      await page.getByText("Maya Chen").click();
      await page.getByText("Order #8").waitFor();
      await check(`${theme}-history`);
      await page.getByRole("link", { name: "Next", exact: true }).click();
      const order = page.getByRole("link", { name: /Order #7/ });
      assert.equal(await order.getAttribute("href"), "/admin/orders?order=7");
      await page.reload();
      await page.getByText("Order #7").waitFor();
      await page.getByText("All customers").click();
      await page.getByText("Maya Chen").waitFor();
      assert.equal(
        await page.getByLabel("Search customers by name or email").inputValue(),
        "Chen",
      );
    }
    await page.goto(`${origin}/admin/customers?search=missing`);
    await page.getByText("No customers match this search.").waitFor();
    const denied = await page.goto(`${origin}/admin/customers?search=denied`);
    assert.equal(denied.status(), 403);
    await page.getByText("Administrator access required").waitFor();
    await page.close();
  }
});
