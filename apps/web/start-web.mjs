import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

/** Serves the built web app until the test ends, with every API at `api` */
export async function startWeb(t, api, env = {}) {
  // Parallel fixtures otherwise all probe port 3000 before binding it.
  // react-router-serve logs the configured port, so PORT=0 would print 0.
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const testPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const web = spawn(
    process.execPath,
    ["node_modules/@react-router/serve/bin.cjs", "build/server/index.js"],
    {
      cwd: import.meta.dirname,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        PORT: String(testPort),
        HOST: "127.0.0.1",
        NODE_ENV: "development",
        ENVIRONMENT: "development",
        SESSION_SECRET: "test-secret",
        AUTH_API_URL: api,
        ORDER_API_URL: api,
        PRODUCT_API_URL: api,
        STRIPE_PUBLISHABLE_KEY: "pk_test_disabled",
        ...(typeof env === "function"
          ? env(`http://127.0.0.1:${testPort}`)
          : env),
      },
    },
  );
  // On SIGTERM it would keep serving the connections the next test reuses
  t.after(async () => {
    if (web.kill("SIGKILL")) await once(web, "exit");
  });
  const lines = createInterface({ input: web.stdout });
  for await (const line of lines) {
    const port = line.match(
      /\[react-router-serve\] http:\/\/localhost:(\d+)/,
    )?.[1];
    if (port) {
      web.stdout.resume();
      return `http://127.0.0.1:${port}`;
    }
  }
  throw new Error("Could not start the built web app");
}
