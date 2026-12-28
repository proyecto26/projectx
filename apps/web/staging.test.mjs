import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

test("staging login behind the private gateway", async (t) => {
  const calls = [];
  const auth = createServer((req, res) => {
    req.resume();
    const visitor = req.headers["x-projectx-visitor"];
    calls.push([
      req.url,
      visitor,
      req.headers["x-forwarded-for"],
      req.headers["cf-connecting-ip"],
    ]);
    res.writeHead(visitor === "192.0.2.1" ? 429 : 201).end();
  });
  auth.listen(0, "127.0.0.1");
  await once(auth, "listening");
  t.after(() => auth.close());
  delete process.env.FORWARD_GATEWAY_VISITOR;
  const host = "shop.example.test";
  const secret = randomUUID();
  Object.assign(process.env, {
    NODE_ENV: "production",
    STAGING_WEB_HOST: host,
    SESSION_SECRET: secret,
    STRIPE_PUBLISHABLE_KEY: "pk_test_fixture0000000000",
    AUTH_API_URL: `http://127.0.0.1:${auth.address().port}`,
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
  const submit = (origin, visitor, intent = "login") =>
    handle(
      new Request(`http://${host}/login.data`, {
        method: "POST",
        headers: {
          origin,
          cookie,
          "X-ProjectX-Visitor": visitor,
          "X-Forwarded-For": "192.0.2.99",
          "CF-Connecting-IP": "192.0.2.98",
        },
        body: new URLSearchParams({
          csrf,
          intent,
          email: "buyer@example.test",
          code: "123456",
        }),
      }),
    );
  const origin = `https://${host}`;
  const rejected = await submit("https://other.example.test", "192.0.2.1");
  assert.equal(rejected.status, 400);
  assert.equal(calls.length, 0);

  // An exposed web server ignores even a valid address by default.
  assert.equal((await submit(origin, "192.0.2.1")).status, 200);
  process.env.FORWARD_GATEWAY_VISITOR = "true";
  for (const intent of ["login", "verify-code"]) {
    const blocked = await submit(origin, "192.0.2.1", intent);
    assert.equal(blocked.status, 429);
    assert.match(await blocked.text(), /Too many attempts/);
  }
  assert.equal((await submit(origin, "192.0.2.2")).status, 200);
  assert.equal((await submit(origin, "192.0.2.1, 192.0.2.2")).status, 200);
  assert.deepEqual(calls, [
    ["/auth/login", undefined, undefined, undefined],
    ["/auth/login", "192.0.2.1", undefined, undefined],
    ["/auth/verify-code", "192.0.2.1", undefined, undefined],
    ["/auth/login", "192.0.2.2", undefined, undefined],
    ["/auth/login", undefined, undefined, undefined],
  ]);
});
