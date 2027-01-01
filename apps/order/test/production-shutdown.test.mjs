// Run after building auth, order and product, with DATABASE_URL set to a test DB.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaService } from "@projectx/db";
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

async function openOrderStream(t, temporal, port, secret) {
  const referenceId = randomUUID();
  const db = new PrismaService();
  let user;
  t.after(async () => {
    try {
      if (user) await db.user.delete({ where: { id: user.id } });
    } finally {
      await db.$disconnect();
    }
  });
  user = await db.user.create({
    data: { email: `buyer-${randomUUID()}@example.test`, status: "Active" },
    select: { id: true, email: true },
  });
  await temporal.connection.operatorService.addSearchAttributes({
    namespace: "default",
    searchAttributes: { UserId: 3 }, // Int
  });
  // Leave the order waiting for its creation update. No checkout activity runs.
  await temporal.client.workflow.start("createOrder", {
    taskQueue: "order",
    workflowId: `order-${referenceId}`,
    args: [{ user, order: { referenceId } }],
    searchAttributes: { UserId: [user.id] },
  });
  const encode = (data) =>
    Buffer.from(JSON.stringify(data)).toString("base64url");
  const claims = { sub: user.id, email: user.email };
  const payload = `${encode({ alg: "HS256" })}.${encode(claims)}`;
  const signature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  const response = await fetch(
    `http://127.0.0.1:${port}/order/stream/${referenceId}`,
    {
      headers: { Authorization: `Bearer ${payload}.${signature}` },
      signal: AbortSignal.timeout(30_000),
    },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let snapshot = "";
  while (!snapshot.includes("\n\n")) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    snapshot += value;
  }
  const event = JSON.parse(snapshot.split("data: ")[1]);
  assert.equal(event.type, "state");
  assert.equal(event.state.referenceId, referenceId);
  assert.equal(event.state.status, "Pending");
  return reader;
}

// An order stream may end on its own once the Temporal client disconnects.
// Keep another HTTP request active independently of the worker.
async function pauseRequest(t, port) {
  const req = request(`http://127.0.0.1:${port}/order`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      expect: "100-continue",
    },
  });
  t.after(() => {
    req.destroy();
  });
  req.on("error", (error) => assert.equal(error.code, "ECONNRESET"));
  req.write("{");
  await once(req, "continue", { signal: AbortSignal.timeout(5000) });
  return req;
}

async function finishRequest(req, signal) {
  // Finish beyond the initial one-second health drain. The normal response
  // to an unsigned request should still reach the client.
  await delay(1500, undefined, { signal });
  const response = once(req, "response", { signal });
  req.end("}");
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 401);
}

test("production shutdown", async (t) => {
  assert.ok(process.env.DATABASE_URL, "Set DATABASE_URL to a test database");
  const temporal = await TestWorkflowEnvironment.createTimeSkipping();
  t.after(() => temporal.teardown());

  for (const service of ["auth", "order", "product"]) {
    await t.test(service, async (t) => {
      const port = await freePort();
      const secret = randomUUID();
      const child = spawn(process.execPath, ["dist/main.js"], {
        cwd: new URL(`../../${service}/`, import.meta.url),
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          NODE_ENV: "production",
          [`${service.toUpperCase()}_PORT`]: String(port),
          DATABASE_URL: process.env.DATABASE_URL,
          TEMPORAL_HOST: temporal.address,
          JWT_SECRET: secret,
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

      let stream;
      let active;
      if (service === "order") {
        // One request will finish during shutdown and one will never finish.
        await pauseRequest(t, port);
        active = await pauseRequest(t, port);
        stream = await openOrderStream(t, temporal, port, secret);
      }
      // Docker sends SIGKILL after 10 seconds. Require a clean exit before then.
      const start = performance.now();
      const signal = AbortSignal.timeout(10_000);
      const exit = once(child, "exit", { signal });
      child.kill("SIGTERM");
      const [result, closing] = await Promise.all([
        exit,
        waitForHealth(child, port, 503, signal),
        stream?.closed.catch((error) => {
          // Closing a response at the HTTP deadline can reset its socket.
          assert.equal(error.cause?.code, "UND_ERR_SOCKET");
        }),
        active && finishRequest(active, signal),
      ]);
      await closing.body.cancel();
      assert.deepEqual(result, [0, null]);
      t.diagnostic(
        `SIGTERM to exit in ${Math.round(performance.now() - start)} ms`,
      );
    });
  }
});
