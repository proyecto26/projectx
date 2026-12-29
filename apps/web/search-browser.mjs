import { chromium, expect, webkit } from "@playwright/test";

export async function launchSearchBrowser(t) {
  const name = process.env.SEARCH_BROWSER ?? "chromium";
  if (name !== "chromium" && name !== "webkit") {
    throw new Error("SEARCH_BROWSER must be chromium or webkit");
  }
  const engine = name === "webkit" ? webkit : chromium;
  const browser = await engine.launch({
    executablePath:
      process.env[`PLAYWRIGHT_${name.toUpperCase()}_EXECUTABLE_PATH`],
  });
  t.after(() => browser.close());
  t.diagnostic(`${name} ${browser.version()}`);
  return browser;
}

// Poll from Node. WebKit can block waitForFunction's in-page eval under CSP.
export function waitForPage(page, predicate, arg, timeout = 8000) {
  return expect
    .poll(() => page.evaluate(predicate, arg), { timeout })
    .toBe(true);
}
