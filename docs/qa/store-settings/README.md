# Store settings

These local captures use a fictional store, fixture accounts and the existing app icon as the configured image. They show how a store can change its name, image and contact links without changing the default artwork.

| Chromium | 390 px | 768 px | 1440 px |
| --- | --- | --- | --- |
| Buyer menu | [Mobile](chromium-buyer-390.png) | [Tablet](chromium-buyer-768.png) | [Desktop](chromium-buyer-1440.png) |
| Admin menu | [Mobile](chromium-admin-390.png) | [Tablet](chromium-admin-768.png) | [Desktop](chromium-admin-1440.png) |
| Missing page and footer | [Mobile](chromium-missing-390.png) | [Tablet](chromium-missing-768.png) | [Desktop](chromium-missing-1440.png) |
| Receipt preview | [Mobile](chromium-receipt-390.png) | [Tablet](chromium-receipt-768.png) | [Desktop](chromium-receipt-1440.png) |

Chromium and WebKit passed the same checks at all three widths, including Terms and Privacy, with no horizontal overflow. The browser fixture returns a different response for a buyer, an admin and an unavailable access check. Only the admin sees the dashboard link. The separate Order controller test exercises the real role guard with a simulated membership change.

Build web first, then run the route and branding checks from the repository root.

```sh
pnpm turbo run build --filter=web
SEARCH_BROWSER=chromium node --test apps/web/store-settings.test.mjs
SEARCH_BROWSER=webkit node --test apps/web/store-settings.test.mjs
```

The test follows internal paths anonymously and accepts redirects to login for protected pages. It checks configured mail and social destinations without contacting them. It also renders the email previews without sending mail.
