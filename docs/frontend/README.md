# Frontend (Turborepo)

Run the [mobile buyer and PWA checks](MOBILE_QA.md) before recording device results.

## Common scripts

- Install: `pnpm install`
- Build all: `pnpm build` (runs `turbo run build`)
- Dev web: `pnpm --filter web dev`
- Storybook: `pnpm --filter storybook dev`
- Lint/format: `pnpm check` (Biome)

## UI package

- Build: `pnpm --filter @projectx/ui build`
- Test: `pnpm --filter @projectx/ui test`
- Styles: import `@projectx/ui/styles` from apps. Tailwind is configured in the app via `@tailwindcss/vite`.

## Buyer experience

See the [marketplace design proposal](marketplace/README.md) for the editable Pencil file, responsive previews and review criteria.

## Browser regression tests

Run from the repository root with dependencies installed. Use the browser builds
pinned by Playwright. The search suites default to Chromium and print the engine
and version in the test output. With Playwright 1.64.1 the reference versions
are Chromium 156.0.8078.4 and WebKit 27.2.

```sh
pnpm exec playwright install chromium webkit
# Prisma needs a URL to generate its client. This build does not connect to it.
DATABASE_URL=postgresql://localhost/projectx_browser_tests pnpm turbo run build --filter=web --force
for engine in chromium webkit; do
  SEARCH_BROWSER="$engine" node --test --test-concurrency=1 \
    apps/web/product-search.test.mjs apps/web/photo-search.test.mjs \
    apps/web/mobile-search.test.mjs || exit 1
done
```

On branches containing the checkout recovery suite, run it against the same build.

```sh
for engine in chromium webkit; do
  CHECKOUT_BROWSER="$engine" node --test apps/web/checkout-session.test.mjs || exit 1
done
```

The tests use the built app with its CSP intact. When the build includes
`buyer-sw.js`, the product link test checks that the worker controls the page
after reload at 390 and 1440 px. The loopback server then serves an HTML login
response and checks that the browser sends a GET without a subsequent link POST.
These checks use local API fixtures and do not exercise live payments.
