// Build web first. The API fixture never connects to Stripe.
import assert from "node:assert/strict";
import test from "node:test";
import { createCookieSessionStorage } from "react-router";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

const user = { id: 1, email: "buyer@example.test" };
const shippingAddress =
  "Alex Rivera\n17 Market Street\nOakland, CA 94607\nUnited States";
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

test("confirm a full refund and reopen both receipts", async (t) => {
  const browser = await launchSearchBrowser(t);
  let calls = 0;
  let returned = false;
  let partial = true;
  let repaid = 0;
  const api = await listen(t, (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/auth/user") return json(res, user);
    if (pathname === "/product/categories") return json(res, []);
    const admin = "/order/orders/admin";
    if (pathname === `${admin}/list`)
      return json(res, { orders: [], total: 0, page: 1, limit: 10 });
    if (pathname === `${admin}/counts`)
      return json(res, {
        total: 1,
        pending: 0,
        inProduction: calls === 3 ? 0 : 1,
        completed: 0,
      });
    if (pathname === "/order/history")
      return json(res, {
        orders: [
          {
            id: 8,
            status: "Cancelled",
            paymentStatus: repaid
              ? "Repaid"
              : returned
                ? "RefundFailed"
                : "Refunded",
            totalPrice: 32,
            createdAt: "2026-12-29T12:00:00Z",
          },
        ],
      });
    if (
      pathname === `${admin}/8/refund/repaid` &&
      req.method === "POST" &&
      returned
    ) {
      repaid++;
      return json(res, { status: "Repaid" });
    }
    if (
      pathname === `${admin}/8/refund${calls === 2 ? "/check" : ""}` &&
      req.method === "POST"
    ) {
      if (partial) return json(res, {}, 409);
      calls++;
      if (calls === 1) return json(res, {}, 400);
      return json(res, { status: calls === 2 ? "Pending" : "Refunded" });
    }
    if (pathname === `${admin}/8` || pathname === "/order/summary/8")
      return json(res, {
        id: 8,
        referenceId: "190bba20-827d-4745-9b65-07ba532b3433",
        status: calls === 3 ? "Cancelled" : "Confirmed",
        refundPending: calls === 2,
        customer: user,
        payment: {
          provider: "Stripe",
          transactionId: "pi_mock",
          amount: 32,
          status: repaid
            ? "Repaid"
            : returned
              ? "RefundFailed"
              : calls === 3
                ? "Refunded"
                : "Completed",
          ...(repaid && {
            repaidAt: "2026-12-31T12:00:00Z",
            repaidBy: "admin@example.test",
          }),
        },
        items: [
          {
            id: 1,
            productId: 1,
            product: { name: "Glass marble" },
            productName: "Glass marble",
            quantity: 1,
            priceAtPurchase: 22,
            total: 22,
          },
        ],
        subtotal: 22,
        totalPrice: 32,
        shippingAddress,
        shippingCost: 10,
        taxAmount: 0,
      });
    return json(res, {}, 404);
  });
  const origin = await startWeb(t, api);
  for (const width of [390, 768, 1440]) {
    calls = 0;
    returned = false;
    partial = true;
    repaid = 0;
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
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
        `${step} at ${width}px`,
      );
      if (!step.startsWith("history")) {
        const address = page.getByText(shippingAddress, { exact: true });
        await address.waitFor();
        assert.equal(await address.textContent(), shippingAddress);
      }
      if (process.env.REFUND_EVIDENCE)
        await page.screenshot({
          path: `${process.env.REFUND_EVIDENCE}/${step}-${width}.png`,
          fullPage: true,
        });
    };
    await page.goto(`${origin}/admin/orders?order=8`, {
      waitUntil: "networkidle",
    });
    const open = page.getByText("Refund order", { exact: true });
    const confirm = page.getByRole("button", { name: "Confirm full refund" });
    await open.click();
    await confirm.waitFor();
    await check("confirm");
    assert.equal(calls, 0);
    const show = async () => {
      await page.locator("button[value=Shipped]:enabled").waitFor();
      if (!(await open.evaluate((node) => node.closest("details").open)))
        await open.click();
    };
    await confirm.click();
    await page.getByText(/already returned part of this payment/).waitFor();
    await show();
    await check("partial");
    partial = false;
    await confirm.click();
    await page.getByText(/Refund unavailable/).waitFor();
    await show();
    await confirm.click();
    const refresh = page.getByRole("button", { name: "Check refund status" });
    await refresh.waitFor();
    assert.equal(await page.locator("button[value=Shipped]").count(), 0);
    assert.equal(
      await page.getByRole("button", { name: "Print label" }).count(),
      0,
    );
    await check("pending");
    await refresh.click();
    await page.getByText("Payment · Refunded").waitFor();
    await page.reload();
    await page.getByText("Payment · Refunded").waitFor();
    assert.equal(await open.count(), 0);
    assert.equal(calls, 3);
    assert.equal(
      await page.getByRole("button", { name: "Print label" }).count(),
      0,
    );
    await check("admin");
    await page.goto(`${origin}/order/8/summary`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Order cancelled" }).waitFor();
    await page.getByText("Refunded", { exact: true }).waitFor();
    assert.ok(!(await page.content()).includes("pi_mock"));
    await check("buyer");
    await page.goto(`${origin}/orders`, { waitUntil: "networkidle" });
    await page.getByText("Refunded", { exact: true }).waitFor();
    await check("history");
    returned = true;
    await page.reload();
    await page.getByText("Refund failed", { exact: true }).waitFor();
    assert.equal(await page.getByText("Refunded", { exact: true }).count(), 0);
    await check("history-failed");
    await page.goto(`${origin}/order/8/summary`, { waitUntil: "networkidle" });
    await page.getByText(/Your refund failed/).waitFor();
    await page.getByRole("heading", { name: "Order cancelled" }).waitFor();
    assert.equal(await page.getByText(/refunded/i).count(), 0);
    await check("buyer-failed");
    await page.goto(`${origin}/admin/orders?order=8`, {
      waitUntil: "networkidle",
    });
    await page.getByText("Refund failed", { exact: true }).waitFor();
    await page.getByText(/Verify the refund in Stripe/).waitFor();
    assert.equal(await open.count(), 0);
    assert.equal(await refresh.count(), 0);
    assert.equal(
      await page.getByRole("button", { name: "Print label" }).count(),
      0,
    );
    assert.equal(await page.locator("button[value=Shipped]").count(), 0);
    assert.equal(calls, 3);
    await check("admin-failed");
    await page.getByText("Record repayment", { exact: true }).click();
    const record = page.getByRole("button", { name: "Confirm repayment" });
    await record.waitFor();
    await check("repaid-confirm");
    assert.equal(repaid, 0);
    await record.click();
    await page.getByText("Customer repaid", { exact: true }).waitFor();
    await page
      .getByText(/Recorded on 2026-12-31 by admin@example\.test\./)
      .waitFor();
    assert.equal(repaid, 1);
    assert.equal(await record.count(), 0);
    assert.equal(
      await page.getByText("Refund failed", { exact: true }).count(),
      0,
    );
    await check("admin-repaid");
    await page.goto(`${origin}/order/8/summary`, { waitUntil: "networkidle" });
    await page.getByText(/The store repaid you/).waitFor();
    await page.getByText("Repaid", { exact: true }).waitFor();
    assert.equal(await page.getByText(/Your refund failed/).count(), 0);
    assert.ok(!(await page.content()).includes("admin@example.test"));
    await check("buyer-repaid");
    await page.goto(`${origin}/orders`, { waitUntil: "networkidle" });
    await page.getByText("Repaid", { exact: true }).waitFor();
    assert.equal(
      await page.getByText("Refund failed", { exact: true }).count(),
      0,
    );
    await check("history-repaid");
    await page.close();
  }
});
