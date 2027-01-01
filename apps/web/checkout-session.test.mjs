// Build web first, then run node --test apps/web/checkout-session.test.mjs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { createCookieSessionStorage } from "react-router";
import { waitForPage } from "./search-browser.mjs";
import { startWeb } from "./start-web.mjs";

const buyer = { id: 1, email: "buyer@example.test" };
const secret = randomUUID();
const shippingAddress = {
  name: "Alex Rivera",
  address: "17 Market Street",
  city: "Oakland",
  region: "CA",
  postalCode: "94607",
  country: "United States",
};

// Fill the cart once per tab, as a buyer who added one product.
const seedCart = (page) =>
  page.addInitScript(() => {
    const key = "react-use-cart-shopping-cart";
    if (sessionStorage.getItem("cart-seeded")) return;
    sessionStorage.setItem("cart-seeded", "true");
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          id: "shopping-cart",
          items: [
            {
              id: "117",
              price: 22,
              name: "Glass marble",
              quantity: 1,
              itemTotal: 22,
            },
          ],
          isEmpty: false,
          totalItems: 1,
          totalUniqueItems: 1,
          cartTotal: 22,
        }),
      );
  });

// Exercise the real route, session cookie, cart and workflow client. Only the
// API responses are fixtures. No Stripe or email calls leave this process.
test("checkout session recovery", { timeout: 180000 }, async (t) => {
  let scenario;
  const server = createServer(async (req, res) => {
    const send = (status, body = {}) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader(
      "Access-Control-Allow-Headers",
      "authorization, content-type",
    );
    if (req.method === "OPTIONS") return send(200);
    const { kind, ref } = scenario;
    const renewed = req.headers.authorization === "Bearer renewed";
    if (req.url === "/auth/login") return send(200);
    if (req.url === "/auth/verify-code")
      return send(200, { accessToken: "renewed", user: buyer });
    const state = { orderId: 17, status: "Pending", clientSecret: "fixture" };
    if (req.url === `/order/status/${ref}`) {
      scenario.lookups++;
      if (kind === "lookup 401" && !renewed) return send(401);
      if (kind === "lookup 503") return send(503);
      if (!scenario.exists) return send(404);
      return send(200, state);
    }
    if (req.url === "/order" && req.method === "POST") {
      let raw = "";
      for await (const part of req) raw += part;
      scenario.requests.push(JSON.parse(raw));
      if (kind.startsWith("retry") && scenario.requests.length === 1) {
        scenario.exists = kind === "retry existing";
        if (scenario.exists) scenario.created++;
        return send(500);
      }
      if (kind === "start 401" && !renewed) return send(401);
      scenario.created++;
      scenario.exists = true;
      return send(201, {
        orderId: 17,
        referenceId: ref,
        clientSecret: "fixture",
      });
    }
    if (req.url === `/order/stream/${ref}`) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // The Order API sends an initial snapshot. A heartbeat alone would
      // trigger fallback polling when a receipt reload closes the stream.
      res.write(`data: ${JSON.stringify({ type: "state", state })}\n\n`);
      return;
    }
    if (req.url === "/order/summary/17") {
      if (kind === "summary 401" && !renewed) return send(401);
      if (kind === "summary 503") return send(503);
      return send(200, {
        id: 17,
        referenceId: ref,
        status: kind === "payment preview" ? "Pending" : "Confirmed",
        items: [],
        subtotal: 22,
        shippingAddress:
          "Alex Rivera\n17 Market Street\nOakland, CA 94607\nUnited States",
        shippingCost: 6.25,
        totalPrice: 28.25,
      });
    }
    return send(503);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const api = `http://127.0.0.1:${server.address().port}`;
  const origin = await startWeb(t, api, { SESSION_SECRET: secret });
  const engine = process.env.CHECKOUT_BROWSER ?? "chromium";
  assert.ok(engine === "chromium" || engine === "webkit");
  const browser = await (engine === "webkit" ? webkit : chromium).launch({
    executablePath:
      process.env[`PLAYWRIGHT_${engine.toUpperCase()}_EXECUTABLE_PATH`],
  });
  t.after(() => browser.close());
  const storage = createCookieSessionStorage({
    cookie: { name: "__auth", secrets: [secret] },
  });
  const sessionCookie = async (user) => {
    const session = await storage.getSession();
    session.set("accessToken", "original");
    session.set("user", user);
    const value = (await storage.commitSession(session))
      .split(";")[0]
      .slice("__auth=".length);
    return { name: "__auth", url: origin, value, httpOnly: true };
  };
  const cookie = await sessionCookie(buyer);

  for (const width of [390, 768, 1440]) {
    for (const kind of [
      "changed reference",
      "retry existing",
      "retry missing",
      "guest",
      "lookup 401",
      "start 401",
      "summary 401",
      "missing",
      "payment preview",
      "empty",
      "lookup 503",
      "summary 503",
    ]) {
      await t.test(`${width}px ${kind}`, async (run) => {
        let ref = randomUUID();
        const existing = kind.startsWith("summary");
        const hasCart = !existing && kind !== "empty";
        scenario = {
          ref,
          kind,
          exists: existing,
          requests: [],
          created: 0,
          lookups: 0,
        };
        const page = await browser.newPage({
          viewport: { width, height: 844 },
          isMobile: width === 390,
          hasTouch: width === 390,
        });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        run.after(async () => {
          await page.context().close();
          assert.deepEqual(errors, []);
        });
        page.setDefaultTimeout(8000);
        await page.route("**/*", (route) =>
          [origin, api].includes(new URL(route.request().url()).origin)
            ? route.continue()
            : route.abort(),
        );
        // Keep Stripe.js pending. The buyer can already review the order
        // while the payment element loads, without contacting the provider.
        if (kind === "payment preview")
          await page.route("https://js.stripe.com/**", () => {});
        if (kind !== "guest") await page.context().addCookies([cookie]);
        if (hasCart) await seedCart(page);
        const cart = () =>
          page.evaluate(
            () =>
              JSON.parse(localStorage.getItem("react-use-cart-shopping-cart"))
                .items,
          );
        if (kind === "guest") {
          await page.goto(`${origin}/privacy`);
          await page
            .locator("header button.btn-circle")
            .filter({ hasText: "1" })
            .click();
          // An identity gateway can redirect to another origin before the loader runs.
          const first = page.waitForRequest((request) =>
            new URL(request.url()).pathname.startsWith("/checkout/"),
          );
          await page
            .getByRole("button", { name: "Proceed to Checkout" })
            .click();
          const request = await first;
          assert.equal(request.resourceType(), "document");
          ref = new URL(request.url()).pathname.split("/").pop();
          assert.match(ref, /^[a-f0-9-]{36}$/);
          scenario.ref = ref;
        } else if (kind === "changed reference") {
          const previous = randomUUID();
          let release;
          const pending = new Promise((resolve) => {
            release = resolve;
          });
          await page.route(`${api}/order/status/${previous}`, async (route) => {
            if (route.request().method() === "OPTIONS") return route.fallback();
            await pending;
            await route.fulfill({
              status: 404,
              headers: { "Access-Control-Allow-Origin": origin },
              json: {},
            });
          });
          const started = page.waitForRequest(
            (req) =>
              req.url() === `${api}/order/status/${previous}` &&
              req.method() === "GET",
          );
          await page.goto(`${origin}/checkout/${previous}`, {
            waitUntil: "domcontentloaded",
          });
          await started;
          const nextLookup = page.waitForRequest(
            (req) =>
              req.url() === `${api}/order/status/${ref}` &&
              req.method() === "GET",
          );
          await page.evaluate((next) => {
            return window.__reactRouterDataRouter.navigate(`/checkout/${next}`);
          }, ref);
          await nextLookup;
          release();
        } else
          await page.goto(`${origin}/checkout/${ref}`, {
            waitUntil: "domcontentloaded",
          });
        const draft = () =>
          page.evaluate(() => sessionStorage.getItem("buyer:checkout-address"));
        const submitAddress = async (restored = false) => {
          const button = page.getByRole("button", {
            name: "Continue to payment",
          });
          await button.waitFor();
          if (kind === "missing") {
            await button.click();
            const invalid = page.locator('input[aria-invalid="true"]');
            await invalid.first().waitFor();
            assert.equal(await invalid.count(), 6);
            assert.equal(scenario.requests.length, 0);
            assert.equal(
              await page.evaluate(() => document.activeElement.name),
              "name",
            );
            assert.equal(
              await page.evaluate(
                () => document.documentElement.scrollWidth - innerWidth,
              ),
              0,
            );
          }
          for (const [field, value] of Object.entries(shippingAddress)) {
            const input = page.locator(`input[name="${field}"]`);
            assert.equal(await input.inputValue(), restored ? value : "");
            if (restored) continue;
            if (kind === "missing") {
              assert.equal(
                await page.evaluate(() => document.activeElement.name),
                field,
              );
              await page.keyboard.type(value);
              if (field !== "country") await page.keyboard.press("Tab");
            } else {
              await input.fill(value);
            }
          }
          if (kind === "missing") await page.keyboard.press("Enter");
          else await button.click();
        };
        if (kind.startsWith("retry") || kind === "start 401")
          await submitAddress();
        if (kind.startsWith("retry")) {
          await page
            .getByRole("heading", { name: "Checkout unavailable" })
            .waitFor();
          assert.equal((await cart()).length, 1);
          await page
            .locator("header button.btn-circle")
            .filter({ hasText: "1" })
            .click();
          await page
            .getByRole("button", { name: "Proceed to Checkout" })
            .click();
        }
        if (kind.endsWith("401")) {
          const signIn = page.getByRole("button", {
            name: "Sign in to continue",
          });
          await signIn.waitFor();
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth - innerWidth,
            ),
            0,
          );
          assert.equal(scenario.created, 0);
          if (hasCart) assert.equal((await cart()).length, 1);
          const invalid = await page.request.post(page.url(), {
            form: { intent: "sign-in", csrf: "invalid" },
          });
          assert.equal(invalid.status(), 403);
          if (kind === "lookup 401") {
            await page.context().clearCookies({ name: "__csrf" });
            await signIn.click();
            await page.getByText(/form expired/i).waitFor();
            assert.equal(scenario.created, 0);
          }
          await signIn.click();
        }
        if (kind === "guest" || kind.endsWith("401")) {
          await page.waitForURL(`${origin}/login?checkout=${ref}`);
          assert.ok(
            !(await page.context().cookies()).some((c) => c.name === "__auth"),
          );
          if (hasCart) assert.equal((await cart()).length, 1);
          await page.waitForLoadState("networkidle");
          await page.locator("input[name=email]").fill(buyer.email);
          await page.getByRole("button", { name: "Send Login Code" }).click();
          await page
            .locator("input[type=number]")
            .first()
            .pressSequentially("123456");
        }
        if (kind === "empty" || kind.endsWith("503")) {
          await page
            .getByRole("heading", { name: "Checkout unavailable" })
            .waitFor();
          assert.equal(scenario.requests.length, 0);
          if (hasCart) assert.equal((await cart()).length, 1);
          return;
        }
        if (!existing && kind !== "retry existing")
          await submitAddress(kind === "retry missing" || kind === "start 401");
        if (kind === "payment preview") {
          await page
            .getByRole("heading", { name: "Secure checkout" })
            .waitFor();
          await page.getByText(/17 Market Street/).waitFor();
          await page.getByText("$6.25", { exact: true }).waitFor();
          assert.equal(scenario.created, 1);
          return;
        }
        await page.waitForURL(`${origin}/order/17/summary`);
        if (kind.startsWith("retry")) assert.equal(scenario.lookups, 2);
        const receiptReady = async () => {
          await page
            .getByRole("heading", { name: "Order confirmed" })
            .waitFor();
          // WebKit aborts lazy route discovery if we reload or close as soon
          // as the heading renders. Wait until the history link is registered.
          await waitForPage(page, () =>
            Boolean(
              window.__reactRouterManifest?.routes["routes/order/history"],
            ),
          );
        };
        await receiptReady();
        assert.equal(await draft(), null);
        await page.reload();
        await receiptReady();
        await page.getByText(/17 Market Street/).waitFor();
        await page.getByText("$6.25", { exact: true }).waitFor();
        assert.equal(scenario.created, existing ? 0 : 1);
        assert.equal(
          scenario.requests.length,
          existing
            ? 0
            : kind === "start 401" || kind === "retry missing"
              ? 2
              : 1,
        );
        for (const body of scenario.requests) {
          assert.equal(body.referenceId, ref);
          assert.deepEqual(body.shippingAddress, shippingAddress);
          assert.equal(body.shippingCost, undefined);
          assert.deepEqual(body.items, [{ productId: 117, quantity: 1 }]);
        }
      });
    }
  }

  await t.test("the address draft stays with its buyer", async (run) => {
    const ref = randomUUID();
    scenario = { ref, kind: "draft", requests: [], created: 0, lookups: 0 };
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    run.after(() => page.context().close());
    page.setDefaultTimeout(8000);
    await page.route("**/*", (route) =>
      [origin, api].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort(),
    );
    await page.context().addCookies([cookie]);
    await seedCart(page);
    const city = page.locator('input[name="city"]');

    await page.goto(`${origin}/checkout/${ref}`);
    await city.fill(shippingAddress.city);
    await page.reload();
    await city.waitFor();
    assert.equal(await city.inputValue(), shippingAddress.city);

    const other = { id: 2, email: "other@example.test" };
    await page.context().addCookies([await sessionCookie(other)]);
    await page.reload();
    await city.waitFor();
    assert.equal(await city.inputValue(), "");

    await city.fill("Bogota");
    await page.goto(`${origin}/logout`);
    await page.waitForURL(`${origin}/login`);
    await waitForPage(
      page,
      () => sessionStorage.getItem("buyer:checkout-address") === null,
    );
    assert.equal(scenario.requests.length, 0);
  });
});
