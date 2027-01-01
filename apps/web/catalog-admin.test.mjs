import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { createCookieSessionStorage } from "react-router";
import { launchSearchBrowser } from "./search-browser.mjs";
import { json, listen } from "./search-stack.mjs";
import { startWeb } from "./start-web.mjs";

test("manage products from the dashboard", async (t) => {
  const user = { id: 1, email: "editor@example.test" };
  let current;
  const api = await listen(t, async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/auth/user") return json(res, user);
    const base = "/product/admin/products";
    if (!url.pathname.startsWith(base)) return json(res, []);
    if (req.headers.authorization !== "Bearer editor")
      return json(res, {}, 403);
    if (req.method === "POST" || req.method === "PUT") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      current = {
        ...JSON.parse(Buffer.concat(chunks).toString()),
        id: 7,
        sku: "PX-7",
      };
      return json(res, current);
    }
    if (url.pathname === `${base}/7`) return json(res, current);
    const products = current ? [current] : [];
    return json(res, { total: products.length, limit: 20, products });
  });
  const root = await startWeb(t, api, { STORE_NAME: "Oak & Elm" });
  const browser = await launchSearchBrowser(t);
  const store = createCookieSessionStorage({
    cookie: { name: "__auth", secrets: ["test-secret"] },
  });
  for (const width of [390, 768, 1440])
    await t.test(`create and update at ${width}`, async (t) => {
      current = undefined;
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      t.after(() => page.close());
      page.setDefaultTimeout(6000);
      async function role(name) {
        const session = await store.getSession();
        session.set("user", user);
        session.set("accessToken", name);
        const value = (await store.commitSession(session))
          .split(";")[0]
          .slice("__auth=".length);
        await page.context().addCookies([{ url: root, name: "__auth", value }]);
      }
      await role("editor");
      await page.goto(`${root}/admin/products`);
      assert.equal(await page.title(), "Oak & Elm - Manage products");
      await page.getByRole("link", { name: "Add product" }).press("Enter");
      await page.getByLabel("Name", { exact: true }).fill("Ceramic planter");
      await page.getByLabel("Category", { exact: true }).fill("Garden");
      await page.getByLabel("Price (USD)").fill("12.75");
      const save = page.getByRole("button", { name: "Save product" });
      await save.press("Enter");
      await page.getByRole("link", { name: "View product" }).click();
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
        "Ceramic planter",
      );
      await page.getByLabel("Price (USD)").fill("15.99");
      await page
        .getByRole("combobox", { name: "Status" })
        .selectOption("Available");
      await save.press("Enter");
      await page.getByText("Product saved.", { exact: false }).waitFor();
      await page.reload();
      await expect(page.getByText("$15.99")).toHaveCount(1);
      assert.equal(current.status, "Available");

      const filtered = `${root}/admin/products?search=Ceramic&status=Available&page=2`;
      await page.goto(filtered);
      const edit = page.getByRole("link", { name: "Edit Ceramic planter" });
      for (const name of ["Cancel", "All products"]) {
        await edit.click();
        await page.getByRole("link", { name }).click();
        await page.waitForURL(filtered);
      }
      await edit.click();
      await page.getByLabel("Price (USD)").fill("16.50");
      await save.click();
      await page.waitForURL(`${filtered}&saved=7`);
      await expect(page.getByLabel("Filter catalog")).toHaveValue("Ceramic");
      await expect(page.getByText("$16.50")).toHaveCount(1);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        ),
        false,
      );
      await role("buyer");
      await page.goto(`${root}/admin/products`);
      await expect(
        page.getByRole("heading", { name: "Administrator access required" }),
      ).toBeVisible();
    });
});
