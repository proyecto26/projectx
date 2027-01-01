// Run after building this package.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";

// Start the service, stop it like Docker does and collect what it logged.
async function stop(t, worker) {
  const service = new URL("./shutdown-service.mjs", import.meta.url).pathname;
  const child = spawn(process.execPath, [service], {
    env: { ...process.env, WORKER: worker },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill("SIGKILL"));
  const closed = once(child, "close", { signal: AbortSignal.timeout(30_000) });
  let output = "";
  for await (const chunk of child.stdout) {
    const running = output.includes("Application is running");
    output += chunk;
    if (!running && output.includes("Application is running"))
      child.kill("SIGTERM");
  }
  return { exit: await closed, output };
}

test("a service exits cleanly after its worker drains", async (t) => {
  const { exit, output } = await stop(t, "drains");
  assert.deepEqual(exit, [0, null]);
  assert.doesNotMatch(output, /Service shutdown timed out/);
});

test("a stalled worker can't keep the service running", async (t) => {
  const { exit, output } = await stop(t, "stalled");
  assert.deepEqual(exit, [1, null]);
  assert.match(output, /Service shutdown timed out/);
});
