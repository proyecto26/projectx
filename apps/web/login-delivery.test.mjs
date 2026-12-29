// Build web first, then run node --test apps/web/login-delivery.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

test("login delivery recovery", { timeout: 120_000 }, async (t) => {
  const browser = await launchSearchBrowser(t);
  const requests = [];
  let firstAttempt;
  const auth = await listen(t, async (req, res) => {
    if (req.url !== "/auth/login") return json(res, []);
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    if (requests.length === 1) await firstAttempt.promise;
    switch (requests.length) {
      case 1:
      case 4:
        return json(res, { message: "private provider detail" }, 503);
      case 3:
        return json(res, { retryAfterSeconds: 1 }, 429);
      default:
        return json(res, { retryAfterSeconds: 1 }, 201);
    }
  });
  const origin = await startWeb(t, auth);

  for (const width of [390, 768, 1440]) {
    await t.test(`${width}px`, async () => {
      requests.length = 0;
      firstAttempt = Promise.withResolvers();
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      try {
        await page.route("**/*", (route) =>
          route.request().url().startsWith(origin)
            ? route.continue()
            : route.abort(),
        );
        await page.goto(`${origin}/login`, { waitUntil: "networkidle" });
        const email = "shopper@example.test";
        const send = page.getByRole("button", { name: "Send Login Code" });
        const resend = page.getByRole("button", { name: /Send a new code/ });
        const alert = page.getByRole("alert");
        const address = page.getByLabel("Email", { exact: true });
        await address.fill(email);
        await send.click();
        // A pending response must not switch a different email to code entry.
        await expect(address).toBeDisabled();
        await expect(
          page.getByRole("button", { name: "Sending..." }),
        ).toBeDisabled();
        firstAttempt.resolve();
        await expect(alert).toHaveText(/couldn’t send your code/);
        await expect(page.getByText(/private provider detail/)).toHaveCount(0);
        await expect(resend).toHaveCount(0);

        await send.click();
        await expect(resend).toBeDisabled();
        await expect(alert).toHaveCount(0);
        await expect(resend).toBeEnabled();
        await resend.click();
        await expect(alert).toHaveText(/Please wait/);
        await expect(resend).toBeDisabled();

        await resend.click();
        await expect(alert).toHaveText(/couldn’t send your code/);
        await resend.click();
        await expect(page.getByText(/New code sent/)).toBeVisible();
        await expect(alert).toHaveCount(0);
        await expect(resend).toBeDisabled();
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          true,
        );
        await page.getByRole("button", { name: "Back to Email" }).click();
        await expect(send).toBeVisible();
        await expect(alert).toHaveCount(0);
        assert.deepEqual(requests, [
          { email },
          { email },
          { email, resend: true },
          { email, resend: true },
          { email, resend: true },
        ]);
      } finally {
        firstAttempt.resolve();
        await page.close();
      }
    });
  }
});
