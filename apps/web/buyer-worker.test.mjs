import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const origin = "https://shop.example";
function harness() {
  let handler;
  const calls = [];
  runInNewContext(
    readFileSync(new URL("./public/buyer-sw.js", import.meta.url), "utf8"),
    {
      URL,
      Response,
      self: {
        location: { origin },
        addEventListener(type, listener) {
          assert.equal(type, "fetch");
          handler = listener;
        },
      },
      fetch: async (request) => {
        calls.push(request);
        throw new Error("offline");
      },
    },
  );
  function dispatch(path, method = "GET", mode = "navigate") {
    let result;
    handler({
      request: { url: new URL(path, origin).href, method, mode },
      respondWith(value) {
        result = value;
      },
    });
    return result;
  }
  return { dispatch, calls };
}
test("leaves purchases, private pages and data requests to the browser", () => {
  const { dispatch, calls } = harness();
  for (const path of [
    "/login",
    "/order/123",
    "/checkout/abc",
    "/profile",
    "/product/12.data",
    "https://other.example/marketplace",
  ])
    assert.equal(dispatch(path), undefined);
  assert.equal(dispatch("/product/12", "POST"), undefined);
  assert.equal(dispatch("/marketplace", "GET", "cors"), undefined);
  assert.equal(calls.length, 0);
});
test("returns a static retry page for failed public navigations without queuing requests", async () => {
  const { dispatch, calls } = harness();
  for (const path of ["/marketplace?search=private-query", "/product/12"]) {
    const response = await dispatch(path);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const html = await response.text();
    assert.match(html, /Try again/);
    assert.doesNotMatch(html, /private-query/);
  }
  assert.equal(calls.length, 2);
});
