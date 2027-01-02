// Run after building this package.
import assert from "node:assert/strict";
import { test } from "node:test";
import { temporalSecurity } from "../dist/index.js";

test("connects in plain text without the variables", () => {
  assert.deepEqual(temporalSecurity({}), {});
  // Compose passes an unset variable as an empty string
  const empty = { TEMPORAL_TLS: "", TEMPORAL_API_KEY: "" };
  assert.deepEqual(temporalSecurity(empty), {});
  assert.deepEqual(temporalSecurity({ TEMPORAL_TLS: "false" }), {});
});

test("turns TLS on, alone or with an API key", () => {
  assert.deepEqual(temporalSecurity({ TEMPORAL_TLS: "true" }), { tls: true });
  for (const TEMPORAL_TLS of [undefined, "true", "false"])
    assert.deepEqual(
      temporalSecurity({ TEMPORAL_TLS, TEMPORAL_API_KEY: " key\n" }),
      { tls: true, apiKey: "key" },
    );
});

test("rejects a value that isn't true or false", () => {
  assert.throws(
    () => temporalSecurity({ TEMPORAL_TLS: "yes" }),
    /Invalid TEMPORAL_TLS/,
  );
});
