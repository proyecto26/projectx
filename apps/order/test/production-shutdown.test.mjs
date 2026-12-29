// Run after building auth, order and product, with DATABASE_URL set to a test DB.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { TestWorkflowEnvironment } from "@temporalio/testing";

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHealth(child, port, status, signal) {
  while (child.exitCode === null && child.signalCode === null) {
    signal.throwIfAborted();
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal,
    }).catch(() => undefined);
    if (response?.status === status) return response;
    await response?.body?.cancel();
    await delay(100, undefined, { signal });
  }
  assert.fail(`Process exited before /health returned ${status}`);
}

test("production shutdown", async (t) => {
  assert.ok(process.env.DATABASE_URL, "Set DATABASE_URL to a test database");
  const temporal = await TestWorkflowEnvironment.createTimeSkipping();
  t.after(() => temporal.teardown());

  for (const service of ["auth", "order", "product"]) {
    await t.test(service, async (t) => {
      const port = await freePort();
      const child = spawn(process.execPath, ["dist/main.js"], {
        cwd: new URL(`../../${service}/`, import.meta.url),
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          NODE_ENV: "production",
          [`${service.toUpperCase()}_PORT`]: String(port),
          DATABASE_URL: process.env.DATABASE_URL,
          TEMPORAL_HOST: temporal.address,
          JWT_SECRET: randomUUID(),
          LOGIN_CODE_SECRET: randomUUID(),
          RESEND_API_KEY: "disabled",
          EMAIL_FROM: "sender@example.test",
          EMAIL_FROM_NAME: "Test",
          STRIPE_SECRET_KEY: "sk_test_disabled",
          STRIPE_WEBHOOK_SECRET: "whsec_disabled",
        },
      });
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await once(child, "exit");
        }
      });

      // The HTTP port opens before the Temporal worker starts.
      const ready = await waitForHealth(
        child,
        port,
        200,
        AbortSignal.timeout(90_000),
      );
      const { details } = await ready.json();
      if (service !== "product") assert.equal(details.worker.status, "up");

      // Docker sends SIGKILL after 10 seconds. Require a clean exit before then.
      const start = performance.now();
      const signal = AbortSignal.timeout(10_000);
      const exit = once(child, "exit", { signal });
      child.kill("SIGTERM");
      const [result, closing] = await Promise.all([
        exit,
        waitForHealth(child, port, 503, signal),
      ]);
      await closing.body.cancel();
      assert.deepEqual(result, [0, null]);
      t.diagnostic(
        `SIGTERM to exit in ${Math.round(performance.now() - start)} ms`,
      );
    });
  }
});
