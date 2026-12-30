import { once } from "node:events";
import { createServer } from "node:http";
import { startWeb } from "./start-web.mjs";

export const productAt = (id, name = `Result ${id}`) => ({
  id,
  name,
  estimatedPrice: 100 - id,
  status: "Available",
  category: "Sports",
});
export const range = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => productAt(from + i));

export async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export const json = (res, body, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

export const down = (_body, res) => {
  json(res, { statusCode: 503, code: "SEARCH_UNAVAILABLE" }, 503);
  return true;
};

/** The JSON body, plus the image or the product of the vector searches */
async function readSearch(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const similar = req.url.match(/^\/search\/products\/(\d+)\/similar$/)?.[1];
  if (similar) return { similar: Number(similar), ...JSON.parse(body) };
  if (req.url !== "/search/products/image") return JSON.parse(body);
  const form = await new Response(body, { headers: req.headers }).formData();
  const { size, type } = form.get("image");
  return { image: { size, type }, ...JSON.parse(form.get("options")) };
}

/** 30 results in three pages, like the search service. `answer` can take over. */
export async function startStack(t, env = {}) {
  const calls = { search: [], product: [] };
  const control = { answer: null, categoriesDown: false };
  const product = await listen(t, (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/product/categories")
      return json(res, ["Sports"], control.categoriesDown ? 503 : 200);
    const id = url.pathname.match(/^\/product\/(\d+)$/)?.[1];
    if (id)
      return json(res, {
        ...productAt(Number(id)),
        imageUrl:
          "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
      });
    calls.product.push(Object.fromEntries(url.searchParams));
    const page = Number(url.searchParams.get("page"));
    const products = range(201, 213);
    if (url.searchParams.get("sort") === "asc") products.reverse();
    json(res, {
      products: products.slice((page - 1) * 12, page * 12),
      total: 13,
    });
  });
  const search = await listen(t, async (req, res) => {
    const body = await readSearch(req);
    calls.search.push(body);
    if (control.answer?.(body, res, req)) return;
    const [rawOffset, order] = (body.cursor ?? "0").split("-");
    const direction = body.reorder ?? order;
    const offset = body.reorder ? 0 : Number(rawOffset);
    const total = body.q === "nothing" ? 0 : 30;
    const all = range(1, total);
    if (direction === "asc") all.reverse();
    const products = all.slice(offset, offset + 12);
    const cursor = String(offset + 12) + (direction ? `-${direction}` : "");
    json(res, {
      products: body.suggest ? products.slice(0, 5) : products,
      cursor: !body.suggest && offset + 12 < total ? cursor : null,
      totalEstimate: total,
      totalIsCapped: body.q === "capped",
      degraded: false,
      mode:
        control.mode ??
        (body.image && body.q
          ? "hybrid"
          : body.image || body.similar || body.url
            ? "vector"
            : "lexical"),
    });
  });
  const origin = await startWeb(t, product, { SEARCH_API_URL: search, ...env });
  return { origin, calls, control };
}
