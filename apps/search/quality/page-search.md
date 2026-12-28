# Search by product page

The internal endpoint for [#126](https://github.com/proyecto26/projectx/issues/126) uses the [bounded reader](product-pages.md) and the same ranking as an uploaded photo. Keep search on the private network. The web proxy must authenticate the shopper, limit concurrent requests, and forward cancellation. Allow 50 seconds at the proxy for a search that has a **45-second total deadline**.

## Opt in

The route is absent by default, including in a semantic deployment. Set all of the following in the search service to enable it. These examples use reserved domains.

| Variable | Example |
| --- | --- |
| `SEARCH_SEMANTIC_ENABLED` | `true` |
| `SEARCH_PAGE_ENABLED` | `true` |
| `SEARCH_PAGE_HOSTS` | `shop.example.test,outlet.example.test` |
| `SEARCH_PAGE_IMAGE_HOSTS` | `images.example.test` |

The [semantic search prerequisites](../../../docs/ai/search/VISUAL_SEARCH.md#semantic-search) still apply. Both lists require exact DNS names separated by commas. Subdomains require their own entries. Include a host in both lists if it serves both pages and images. An empty list, wildcard, URL, IP address, port, or missing semantic prerequisite prevents startup when page search is enabled. Catalog ingestion permissions are independent.

Only enable merchants that permit automated requests. The reader rechecks each redirect against the corresponding list. Page and image downloads share a 30-second limit. The 45-second deadline includes both downloads, inference and ranking. It bounds the response even when a database operation already in progress has to finish separately.

## Request and response

Send `POST /search/products/page` with `Content-Type: application/json`. Put the URL only in the body. Keep it out of browser history, logs, and analytics.

```json
{
  "url": "https://shop.example.test/products/vase",
  "categories": ["Home"],
  "minPrice": 5,
  "maxPrice": 40,
  "limit": 4
}
```

Only `url` is required. Supply an HTTPS product page of up to 2,048 UTF-8 bytes, without credentials or a nondefault port. The other fields follow the [search options](../../../packages/models/src/search/search-products.dto.ts). The endpoint accepts no query parameters, text query or cursor.

A successful request returns [ProductSearchResponseDto](../../../packages/models/src/search/product-search.dto.ts) with `mode: "vector"` and up to eight ranked products. Only the image bytes go to inference. A saved ranking uses the photo digest and filters. Neither URL enters the session or the response. For subsequent pages, post `{ "cursor": "…" }` to `/search/products` to reuse that ranking without downloading the page again.

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_SEARCH` | Invalid body, URL format or filters |
| 404 | None | Page search is disabled |
| 422 | `PAGE_IMAGE_UNAVAILABLE` | The page, image, or a redirect was denied or unusable |
| 503 | `SEARCH_UNAVAILABLE` | A deadline expired, or inference or ranking failed |

## Verify locally

Build the workspace dependencies first. The HTTP suite uses a disposable PostgreSQL database with pgvector. Point `DATABASE_URL` at a dedicated local development database. The suite recreates a separate database with suffix `_search_api_test`. It uses stub HTTPS responses and a local embedding server.

```sh
pnpm turbo run build lint typecheck test --filter=@projectx/search --force
pnpm --filter @projectx/search test:integration
```

These checks cover the internal API. The signed-in web flow, a live merchant and retrieval quality each need separate verification.
