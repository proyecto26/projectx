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

test("dashboard shows the selected UTC range and opens order links", async (t) => {
  const browser = await launchSearchBrowser(t);
  let empty = false;
  const api = await listen(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname === "/auth/user") return json(res, user);
    if (pathname === "/product/categories") return json(res, []);
    const admin = "/order/orders/admin";
    if (pathname === `${admin}/access`) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === `${admin}/stats`) {
      const dailySales = Array.from({ length: 30 }, (_, i) => {
        const revenue = empty
          ? 0
          : i === 0
            ? 100
            : i >= 23
              ? [24, 35, 18, 42, 30, 55, 48][i - 23]
              : 0;
        return {
          day: `2026-12-${String(i + 1).padStart(2, "0")}`,
          revenue,
          paidOrders: Number(revenue > 0),
        };
      });
      return json(res, {
        dailySales,
        totalRevenue: empty ? 0 : 352,
        averageOrderValue: empty ? 0 : 44,
        totalCustomers: empty ? 0 : 6,
        completedOrders: empty ? 0 : 4,
        orderCounts: {
          Pending: empty ? 0 : 1,
          Confirmed: empty ? 0 : 3,
          Shipped: empty ? 0 : 1,
          Delivered: empty ? 0 : 4,
          Cancelled: 0,
          Failed: 0,
        },
      });
    }
    if (pathname === `${admin}/list`) {
      assert.equal(searchParams.get("limit"), "5");
      return json(res, {
        orders: empty
          ? []
          : [
              {
                id: 8,
                referenceId: "190bba20-827d-4745-9b65-07ba532b3433",
                customerName: "Alex Rivera",
                status: "Confirmed",
                amount: 48,
                date: "2026-12-30T00:00:00Z",
              },
            ],
      });
    }
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api);
  for (const width of [390, 768, 1440]) {
    empty = false;
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(5000);
    await page.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    );
    await page.context().addCookies([await authCookie(origin)]);
    await page.goto(`${origin}/admin`, { waitUntil: "networkidle" });
    await page.getByText("$252.00", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("link", { name: /Alex Rivera/ })
        .getAttribute("href"),
      "/admin/orders?order=8",
    );
    assert.equal(
      await page
        .getByRole("link", { name: /Confirmed 3/ })
        .getAttribute("href"),
      "/admin/orders?status=Confirmed",
    );
    const check = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      );
    await check();
    if (process.env.DASHBOARD_EVIDENCE)
      await page.screenshot({
        path: `${process.env.DASHBOARD_EVIDENCE}/dashboard-${width}.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: "30 days" }).click();
    await page.getByText("8 paid orders").waitFor();
    await page.getByText("Daily sales by order date").click();
    assert.equal(await page.locator("tbody tr").count(), 30);
    await check();
    empty = true;
    await page.reload();
    await page.getByText("No revenue for this period.").waitFor();
    await page.getByText("No orders found.").waitFor();
    await page.close();
  }
});
