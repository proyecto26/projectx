# Main images from product pages

This is the page reader for [issue #126](https://github.com/proyecto26/projectx/issues/126). The [visual search plan](../../../docs/ai/search/VISUAL_SEARCH.md) sets a target of 80% correct on a fixed set of about 30 pages. This layer stops after validating the selected image header. The storefront, inference and search rankings have separate acceptance checks.

## Read one page

Create `createProductPageImageReader({ pageHosts, imageHosts })` on the server and call the returned function with the page URL and a client cancellation signal. Provide distinct trusted host lists for the page and image. An empty list permits no host. Do not derive either list from a shopper's input or broaden the catalog ingestion list. Keep `selectedUrl` private to evaluation. The query image is in `buffer`.

- Both downloads share a 30-second deadline. Each follows at most three redirects. At every hop the [origin reader](../src/app/activities/download-origin.ts) requires HTTPS on port 443 and checks the IPv4 addresses at socket lookup. It rejects credentials, literal IPs, private addresses and compressed responses.
- HTML must have type `text/html` and fit in 2 MiB. The reader parses static markup with `htmlparser2` callbacks. It runs no JavaScript and loads no subresources apart from the single chosen image.
- Selection prefers JSON-LD `Product.image`, Open Graph, Twitter, then the largest declared image area. Without dimensions, accept a single image or a unique image whose alt text matches the sole page heading (H1). Ambiguous results fail. Relative links use the final page URL and the first HTML base URL when present.
- The image must fit the 10 MiB photo limit. JPEG, PNG and WebP declarations must match the bytes. The existing photo header check rejects oversized canvases and animated images. Full decoding belongs to the image worker.

## Frozen labels

[The fixture](product-pages.json) contains 30 public page and cover URL pairs from [Books to Scrape](https://books.toscrape.com/), a [practice storefront](https://toscrape.com/). The SHA-256 of the original file is `8ddc342f78d31374c1f2b6acccff97d72fe196bbb19b6f9e31e162781ca9529e`.

An independent pass on 2026-12-28 took the first 30 entries in order from [catalog page 1](https://books.toscrape.com/catalogue/page-1.html) and [page 2](https://books.toscrape.com/catalogue/page-2.html). It fixed the list before labeling, covering catalog IDs 1000 through 971 without replacements. A separate Python reader found the full-size cover in each named `product_gallery`. It required the catalog title, page heading and image alt text to agree after decoding HTML entities and normalizing whitespace. It also checked that the gallery URL differed from the listing thumbnail. All 30 cover URLs are distinct.

This is one static store layout. Even a perfect result establishes little about other merchants, dynamic pages or competing galleries. The offline tests exercise different metadata, redirects, size limits, cancellation and denied addresses.

## Reproduce

Run the offline tests from the repository root after building the search dependencies.

```sh
pnpm turbo run build --filter=@projectx/search --concurrency=1
pnpm --filter @projectx/search test --maxWorkers=1 test/productPageImage.spec.ts test/downloadOrigin.spec.ts
```

For the separate public measurement, verify the input digest and use the approved page and image hosts. The command makes unauthenticated requests sequentially, waits two seconds before each request including redirects, and never retries a blocked page.

```sh
shasum -a 256 apps/search/quality/product-pages.json
node apps/search/quality/measure-product-pages.mjs --approved apps/search/quality/product-pages.json books.toscrape.com books.toscrape.com
```

A match requires a successful image read and equality with the labeled absolute image URL before image redirects, ignoring URL fragments. Query strings count. The report lists each outcome in input order without printing URLs or response bodies. Failures and mismatches stay in the denominator. The threshold is 24 of 30. Exit code 1 means the score is below target. Exit code 2 indicates a setup or input error.

## Measurements on 2026-12-28

Both passes used the same frozen URLs, two explicit host lists limited to `books.toscrape.com`, and the sequential command above. These are live demo results. Offline fixtures are counted separately.

- At `310ce53`, 1 of 30 matched, 29 failed and none returned the wrong URL. The reader accepted one unmeasured image but stopped when several had no declared dimensions. On the second page a guarded request returned HTML with two such images. Only one had alt text matching the sole H1.
- At `99fa118`, 30 of 30 matched, with zero failures and zero mismatches. The reader kept the existing priorities and added the unique title match only when multiple images lacked dimensions. Each match included a successful download and image header check.

The second run exceeded 24 of 30 on this development set. The sample informed the fallback, and the independent label check also used alt text. Generalization still needs an unseen set of stores with other layouts. Neither run evaluated image inference or product rankings.
