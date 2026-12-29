# Moving the marketplace designs into one Pencil document

Use `ProjectX-Design.pen` as the source and `Marketplace.pen` as the working destination for [#175](https://github.com/proyecto26/projectx/issues/175). The [Buyer library](README.md) provides examples. This plan describes where to look. The contents of the two working documents still need comparison.

## Start with the library

1. Preserve both originals. Work on a copy of the destination. List each file’s pages, frames, component IDs, instances, token modes, fonts and linked media.
2. Map each source item to an existing destination item or a new slot. Record both IDs and a decision to reuse, import, reconcile or archive. Compare conflicting versions before replacing anything.
3. On **00 · Buyer / Design system**, reconcile colors, typography, spacing, safe areas, focus and motion first. Then map headers, search, product cards, cart controls, forms, order rows and payment states. Keep seller controls independent.
4. Give the shared Home header separate mark and wordmark slots. At 24 px use the compact X from [#174](https://github.com/proyecto26/projectx/pull/174). Keep the name visible when the symbol is hidden on Profile below 360 px. Use the full illustration for the install icon. Keep one accessible store name and one link to `/marketplace`. Use separate app icon and favicon variants. Preserve a square fallback for missing product photos.
5. Place instances on **10 · Buyer / Mobile** at 390 px first. Mirror them on **20 · Buyer / Desktop** at 1360 px. Keep instance overrides and theme bindings editable.

## Screen matrix

Rows 01–06 follow the documented grid. Rows 07–12 are proposed coverage to check against the [web routes](../../../apps/web/src/routes.tsx). A proposed row does not establish a missing screen in either local file.

| Row and y position | Surface | States to reconcile left to right |
| --- | --- | --- |
| 01 · 0 | Catalog · `/marketplace` | Browse, filters, sorting, no matches, search focus and suggestions. Use a phone sheet and desktop rail. |
| 02 · 1240 | Product · `/product/:id` | Detail, zoom, quantity and price, unavailable, failed read and retry. Keep the purchase action above the safe area. |
| 03 · 2480 | Cart drawer | Empty, filled, added feedback, quantity change, removal and guest checkout. Show the subtotal separately from shipping. |
| 04 · 3720 | Profile · `/profile` | Personal info, address, security, [search below the header](README.md#profile-search-on-both-layouts), save error and saved. Preserve unsaved edits when closing search. |
| 05 · 4960 | Admin · `/admin`, `/admin/orders` | Dashboard, orders, filters, detail, shipping, cancellation, delivered, forbidden and unavailable. |
| 06 · 6200 | Checkout · `/checkout/:referenceId` | Secure payment, checking, confirmed, cancelled, failed, session expired and unavailable. Link outcomes to the receipt in row 08. |
| 07 · 7440 | Login · `/login` | Email, sending, code entry, verification, invalid code and back to email. Preserve the checkout reference on return. |
| 08 · 8680 | Purchases · `/orders`, `/order/:orderId/summary` | History, empty page, pagination, receipt, pending verification, decline with retry and unreadable order. Reuse row 06 outcomes. |
| 09 · 9920 | Search overlays | Photo upload, product link, loading, matches, no results, failure and retry. Reuse the row 01 search field. |
| 10 · 11160 | Recovery | Page not found, failed navigation, offline launch and reconnect. Distinguish a failed read from an uncertain payment. |
| 11 · 12400 | Legal · `/terms`, `/privacy`, `/credits` | Shared reading layout with each title, long copy, links and navigation back. |
| 12 · 13640 | Installed app | Home-screen icon, standalone launch, safe areas, landscape, background and resume. Track physical checks in [#77](https://github.com/proyecto26/projectx/issues/77). |

Use the catalog for `/`. Legacy order detail and history paths redirect to the receipt and purchase list. Keep email previews, search data endpoints and logout actions outside the screen count.

Name frames `NN · Page / Tab or state / Theme`. Pair Light then Dark with 88 px gaps. Reserve device-specific columns on both pages. Append rows every 1240 px. Extend the grid if frames would overlap.

## Review one row at a time

Start with Profile to check that the shared brand, search, form and theme bindings work together. Record each decision in the issue before moving on.

| Source page and ID | Destination page and ID | Decision | Mobile and desktop exports | Remaining differences |
| --- | --- | --- | --- | --- |
| Profile search · pending inventory | Pending inventory | Compare with [#102](https://github.com/proyecto26/projectx/pull/102) | Pending | Check both widths for the former dialog |

- [ ] Reopen the copy. Compare component references, nested overrides, fonts, media paths and credits. Resolve missing assets and overlaps.
- [ ] Compare both themes at both sizes. Check the keyboard, touch targets of at least 44 px, visible focus, text fallback and reduced motion. Check intermediate widths in the browser.
- [ ] Attach the paired exports and any unresolved differences to the issue. Retain existing destination work and keep the originals available.
- [ ] Record physical installation and payment checks separately in [#77](https://github.com/proyecto26/projectx/issues/77) and [#69](https://github.com/proyecto26/projectx/issues/69).
