// Build web first. Run serially with SEARCH_BROWSER=chromium or webkit.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import test from "node:test";
import { createCookie, createCookieSessionStorage } from "react-router";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen, range } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

const buyer = { id: 1, email: "buyer@example.test" };
const storage = createCookieSessionStorage({
  cookie: { name: "__auth", secrets: ["test-secret"] },
});
const token = (exp) =>
  `test.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.fixture`;
async function authCookie(accessToken) {
  const session = await storage.getSession();
  session.set("accessToken", accessToken);
  session.set("user", buyer);
  return (await storage.commitSession(session))
    .split(";")[0]
    .slice("__auth=".length);
}

async function storefront(t) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const renewed = token(expires);
  const calls = { codes: 0, verify: 0, protected: 0 };
  const api = await listen(t, (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/auth/login") {
      calls.codes++;
      return json(res, { ok: true });
    }
    if (pathname === "/auth/verify-code") {
      calls.verify++;
      return json(res, { user: buyer, accessToken: renewed });
    }
    if (pathname === "/product/categories") return json(res, []);
    if (pathname === "/product")
      return json(res, { products: range(1, 2), total: 2 });
    calls.protected++;
    if (req.headers.authorization !== `Bearer ${renewed}`)
      return json(res, {}, 401);
    if (pathname === "/auth/user") return json(res, buyer);
    if (pathname === "/order/history") return json(res, { orders: [] });
    if (pathname === "/order/summary/8")
      return json(res, {
        id: 8,
        items: [],
        status: "Confirmed",
        referenceId: "fixture",
        taxAmount: 0,
        subtotal: 12,
        shippingCost: 0,
        totalPrice: 12,
      });
    return json(res, {}, 403);
  });
  return { origin: await startWeb(t, api), expires, calls };
}

test("protected pages discard expired sessions and keep only safe return fields", async (t) => {
  const { origin, calls } = await storefront(t);
  const cookie = `__auth=${await authCookie(token(1))}`;
  for (const [path, expected] of [
    ["/orders?before=6", "/orders?before=6"],
    ["/profile?section=address", "/profile?section=address"],
    [
      "/order/8/summary?redirect_status=failed",
      "/order/8/summary?redirect_status=failed",
    ],
    [
      "/admin/orders?page=3&status=Pending",
      "/admin/orders?page=3&status=Pending",
    ],
    ["/admin", "/admin"],
    ["/profile?payment_intent_client_secret=private", "/profile"],
  ]) {
    const response = await fetch(origin + path, {
      redirect: "manual",
      headers: { cookie },
    });
    assert.equal(response.status, 302);
    const login = new URL(response.headers.get("location"), origin);
    assert.equal(login.pathname, "/login");
    assert.equal(login.searchParams.get("returnTo"), expected);
    assert.match(response.headers.get("set-cookie"), /__auth=;/);
  }
  assert.equal(calls.protected, 0);
});

test(
  "a buyer can sign in again and return to the same page",
  { timeout: 150000 },
  async (t) => {
    const { origin, calls, expires } = await storefront(t);
    const browser = await launchSearchBrowser(t);
    await t.test(
      "an open tab stops showing a signed-in buyer at expiry",
      async (t) => {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        t.after(() => page.close());
        await page.route(
          (url) => url.origin !== origin,
          (route) => route.abort(),
        );
        const expires = Math.floor(Date.now() / 1000) + 6;
        await page.context().addCookies([
          {
            name: "__auth",
            url: origin,
            value: await authCookie(token(expires)),
          },
        ]);
        await page.goto(`${origin}/terms`, { waitUntil: "domcontentloaded" });
        await page
          .getByRole("button", { name: "Account", exact: true })
          .waitFor({ timeout: 5000 });
        await page
          .getByRole("link", { name: "Log in", exact: true })
          .waitFor({ timeout: 15000 });
      },
    );
    for (const width of [390, 768, 1440]) {
      for (const [path, heading] of [
        ["/orders?before=6", "Order history"],
        ["/profile?section=address", "Your profile"],
        ["/order/8/summary", "Order #8"],
      ]) {
        await t.test(`${width}px ${path}`, async (t) => {
          const page = await browser.newPage({
            viewport: { width, height: 844 },
          });
          t.after(() => page.close());
          page.setDefaultTimeout(10000);
          await page.route(
            (url) => url.origin !== origin,
            (route) => route.abort(),
          );
          await page.context().addCookies([
            {
              name: "__auth",
              url: origin,
              value: await authCookie("refused"),
            },
          ]);
          await page.goto(origin + path, { waitUntil: "networkidle" });
          assert.equal(new URL(page.url()).searchParams.get("returnTo"), path);
          assert.ok(
            !(await page.context().cookies()).some((c) => c.name === "__auth"),
          );
          const stale = path.startsWith("/orders");
          if (stale) await page.context().clearCookies({ name: "__csrf" });
          await page.locator("input[name=email]").fill(buyer.email);
          const send = page.getByRole("button", { name: "Send Login Code" });
          const before = calls.codes;
          await send.click();
          if (stale) {
            await page.getByText(/form expired/i).waitFor();
            assert.equal(calls.codes, before);
            await send.click();
          }
          const firstDigit = page.locator("input[type=number]").first();
          await firstDigit.waitFor();
          const staleVerify = path.endsWith("/summary");
          const verified = calls.verify;
          if (staleVerify)
            await page.context().clearCookies({ name: "__csrf" });
          await firstDigit.pressSequentially(
            String(randomInt(100000, 1000000)),
          );
          if (staleVerify) {
            await page.getByText(/form expired/i).waitFor();
            assert.equal(calls.verify, verified);
            await page.getByRole("button", { name: "Verify Code" }).click();
          }
          await page.waitForURL(origin + path);
          await page
            .getByRole("heading", { name: heading, exact: true })
            .waitFor();
          assert.equal(calls.codes, before + 1);
          assert.equal(calls.verify, verified + 1);
          const cookie = (await page.context().cookies()).find(
            (c) => c.name === "__auth",
          );
          assert.ok(cookie?.expires > 0 && cookie.expires <= expires + 1);
          if (width === 390 && path.startsWith("/profile")) {
            // React Router sends a .data request on in-app navigation.
            await page.context().clearCookies({ name: "__auth" });
            await page
              .getByRole("link", { name: "Security", exact: true })
              .click();
            await page.waitForURL((url) => url.pathname === "/login");
            assert.equal(
              new URL(page.url()).searchParams.get("returnTo"),
              "/profile?section=security",
            );
          }
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
        });
      }
    }
  },
);

test("login validates the submitted destination and never replays a write", async (t) => {
  const { origin, calls } = await storefront(t);
  const login = await fetch(`${origin}/login`);
  const cookie = login.headers
    .getSetCookie()
    .find((v) => v.startsWith("__csrf="))
    ?.split(";")[0];
  assert.ok(cookie);
  const csrf = await createCookie("__csrf", { secrets: ["test-secret"] }).parse(
    cookie,
  );
  assert.ok(csrf);
  const post = (path, fields, auth = "") =>
    fetch(origin + path, {
      method: "POST",
      headers: { origin, cookie: cookie + auth },
      body: new URLSearchParams({ csrf, ...fields }),
      redirect: "manual",
    });
  for (const returnTo of [
    "https://other.example.test",
    "//other.example.test",
    "/\\other.example.test",
    "/%2fother.example.test",
    "/logout",
    "/login",
    "/orders/../logout",
  ]) {
    const result = await post("/login", {
      intent: "verify-code",
      email: buyer.email,
      code: String(randomInt(100000, 1000000)),
      returnTo,
    });
    assert.equal(result.status, 302);
    assert.equal(result.headers.get("location"), "/marketplace");
  }
  const expired = `; __auth=${await authCookie(token(1))}`;
  const result = await post(
    "/admin/orders?order=8",
    { intent: "cancel", order: "8" },
    expired,
  );
  assert.equal(result.status, 303);
  assert.equal(
    new URL(result.headers.get("location"), origin).searchParams.get(
      "returnTo",
    ),
    "/admin/orders?order=8",
  );
  assert.equal(calls.protected, 0);
  const logout = await fetch(`${origin}/logout`, { redirect: "manual" });
  assert.equal(logout.headers.get("location"), "/login");
});

test("unexpected errors provide a safe way back to the store", async (t) => {
  const { origin } = await storefront(t);
  const result = await fetch(`${origin}/terms`, {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams(),
  });
  assert.equal(result.status, 405);
  const html = await result.text();
  assert.match(html, /href="\/marketplace">Back to marketplace/);
  assert.match(html, /<main class="buyer">/);
  assert.doesNotMatch(html, /<pre>|The stack trace is:/);
});
