import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("staging accepts its public HTTPS form behind HTTP and rejects other origins", async () => {
  const host = "shop.example.test";
  const secret = randomUUID();
  Object.assign(process.env, {
    NODE_ENV: "production",
    STAGING_WEB_HOST: host,
    SESSION_SECRET: secret,
    STRIPE_PUBLISHABLE_KEY: "pk_test_fixture0000000000",
    AUTH_API_URL: "http://localhost:8081",
    ORDER_API_URL: "http://localhost:8082",
    PRODUCT_API_URL: "http://localhost:8083",
  });
  const { createCookie, createRequestHandler } = await import("react-router");
  const build = await import("./staging.mjs");
  assert.deepEqual(build.allowedActionOrigins, [host]);
  const handle = createRequestHandler(build, "production");
  const page = await handle(new Request(`http://${host}/login`));
  assert.equal(page.status, 200);
  await page.text();
  const cookie = page.headers
    .getSetCookie()
    .find((v) => v.startsWith("__csrf="))
    ?.split(";")[0];
  assert.ok(cookie);
  const csrf = await createCookie("__csrf", { secrets: [secret] }).parse(
    cookie,
  );
  assert.ok(csrf);
  // The unknown intent exercises the real CSRF check without sending email.
  const submit = (origin) =>
    handle(
      new Request(`http://${host}/login.data`, {
        method: "POST",
        headers: { origin, cookie },
        body: new URLSearchParams({ csrf, intent: "check-origin" }),
      }),
    );
  const response = await submit(`https://${host}`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Invalid intent/);
  const rejected = await submit("https://other.example.test");
  assert.equal(rejected.status, 400);
});
