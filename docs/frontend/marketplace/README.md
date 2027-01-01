# Marketplace buyer design

Open [Buyer.pen](Buyer.pen) in Pencil with [media](media/) beside it. The 110 top-level frames include six library boards, 56 phone screens and 48 desktop screens. The admin header uses the sidebar palette. Seller controls stay independent.

![Desktop catalog with category counts, visible search and eight seeded products](catalog.png)

| Browse | Inspect | Review |
| --- | --- | --- |
| ![Phone catalog](catalog-mobile.png) | ![Product in dark mode](product-dark.png) | ![Guest cart in dark mode](cart-dark.png) |

## Storefront identity

The [Constellations master](../../../apps/web/artwork/projectx.png) places the X against a circular sky. Keep the cloud tips and three suspended containers outside the circle. The [header mark](../../../apps/web/public/logo.svg) embeds a transparent 128 px PNG at the existing URL. Render it at 36 px on phones and 40 px from 768 px. On Profile below 360 px, show the name alone to keep search on the first row. The link gets its accessible name from the wordmark.

The favicon contains transparent 16, 32 and 48 px frames. Apple uses a 180 px opaque tile with the artwork at 88% of its width. The 192 and 512 px install tiles use 74% to keep the illustration within the safe circle. [Compare the two themes and mask previews](../../qa/storefront-brand/identity.png).

To rebrand a fork, replace the square master and run `node apps/web/build-icons.mjs` at the root with Playwright Chromium available. Commit the source and generated files together. Run `node --test apps/web/brand-icons.test.mjs` and inspect the mask previews after replacing the source. The manifest ID, launch path and public icon URLs stay stable.

## Canvas map

For the move from `ProjectX-Design.pen` to `Marketplace.pen`, use the [migration checklist](MIGRATION.md). Counts below describe the archived Buyer library. Inventory each working document separately.

| Pencil page | What belongs here |
| --- | --- |
| 00 · Buyer / Design system | Shared components, semantic tokens and interaction states. Edit the source here. |
| 10 · Buyer / Mobile | Start here. Review browse, filters, no matches, search suggestions, product, zoom, recovery and both drawer states. |
| 20 · Buyer / Desktop | Compare the same journeys at 1360 px. Categories live in the rail. |

Within each device page, use one row per route or overlay family. Keep 01 Catalog, 02 Product and 03 Cart at y = 0, 1240 and 2480. Append new rows at intervals of 1240 px. Name frames `NN · Page / Tab or state / Theme`. Each state gets a light and dark pair, left to right. Leave 88 px between frames. Reserve empty positions for device-specific states so the remaining columns align across pages. Add new device pages in increments of ten. Keep the originals in 00 and change only instance content on device pages.

## Mobile-first review

Start with the 390 px catalog, filter sheet, detail, populated cart and empty cart. Confirm the same choices survive the move to the 1360 px rail and drawer. The standalone recovery screen represents a failed product read in a running app. Retry only the read. Installation and cold offline launch remain open in [#77](https://github.com/proyecto26/projectx/issues/77).

| Filter selection | Failed read |
| --- | --- |
| ![Tools filter showing 14 products](filters-dark.png) | ![Return to catalog or retry](retry.png) |

### Mobile search · [#98](https://github.com/proyecto26/projectx/issues/98)

| Catalog · Light | Catalog · Dark |
| --- | --- |
| ![Suggested products](search-matches.png) | ![Suggested products in dark mode](search-matches-dark.png) |

Use the focus and matches components in board 05. The catalog opens from its search field and Profile from its magnifier. Keep the navigation row sharp and blur the page below it. Focus the input immediately. Keep suggestions above the keyboard and let the panel scroll when space is tight. Submit with the search control or Enter. Close with ×, Escape or a tap outside and restore the trigger, scroll position and any unsaved edits.

### Editing in Pencil

Use the local library in frames 01, 03 and 04 on the Design system page. Frame 05 adds account, order and payment controls. Frame 06 adds checkout recovery. Edit the 37 reusable components in the library. The document contains 560 references, including nested instances. Change product text and images through instance overrides. Switch the parent theme to test both palettes. Frame 02 documents the color and motion choices. These are fixed review sizes. Test intermediate widths in the browser.

## Account and order review

The table records the original export. Start with the light and dark pair in each row. Continue horizontally across the tabs and alternate states. Review the same columns at both widths.

| Row | Phone | Desktop | Review in this order |
| --- | ---: | ---: | --- |
| 04 Profile · y 3720 | 12 | 10 | Personal info, Address, Security, Search (phone in this export), Save error, Saved |
| 05 Admin · y 4960 | 12 | 12 | Dashboard, Orders, Shipping, Cancellation, Delivered, Unavailable |
| 06 Checkout · y 6200 | 14 | 14 | Secure checkout, Order confirmed, Order cancelled, Payment failed, Checking payment, Session expired, Unavailable |

| Personal info | Profile search · mobile | Order filters |
| --- | --- | --- |
| ![Profile form](profile.png) | ![Search field under the Profile header](../../qa/mobile-search/profile-subheader-mobile.png) | ![Admin orders](orders.png) |

### Profile search on both layouts

Use the [current desktop reference](../../qa/mobile-search/profile-subheader-desktop.png) and the mobile capture above for [#102](https://github.com/proyecto26/projectx/pull/102). On Profile the magnifier opens a search row immediately below the Home header at both widths. Keep the header sharp and blur the content below the row. When closing, restore the trigger, scroll position and unsaved form values. The catalog keeps inline search on desktop.

### Administration and checkout

![Desktop dashboard with four metrics and recent orders](dashboard-dark.png)

| Confirmed | Cancelled | Failed |
| --- | --- | --- |
| ![Confirmed payment](confirmed.png) | ![Cancelled order](cancelled.png) | ![Failed payment](failed.png) |

### Checkout recovery

The last four columns of row 06 use the storefront search header. Compare the [expired session on mobile](checkout-expired.png) with the [unavailable checkout on desktop](checkout-unavailable-dark.png). Each state has both themes and sizes.

- If authentication expires, keep the cart and return to the original checkout after sign-in with the same account.
- If the order cannot be read, direct the buyer to order history. A failed read cannot establish whether a payment succeeded.

See [#94](https://github.com/proyecto26/projectx/pull/94) for browser tests and the recovery action.

### Handoff for [#88](https://github.com/proyecto26/projectx/issues/88)

- One saved address belongs to the account. Check the [Profile search interaction](#profile-search-on-both-layouts) with unsaved address edits.
- Order rows show a single next step for the selected status. The unavailable screen keeps a failed read distinct from an empty list.
- The payment example uses one glass marble at $22 plus $10 shipping. Show a result only after checking the order. A pending response keeps the checking state. All names, identifiers and totals are illustrative. The payment fields represent the space reserved for Stripe.
- In Pencil, inspect the three pages, resolve each reference against the library and compare each new frame with its siblings. The 110 top-level frames fit the grid without overlap. All 560 references resolved. In the earlier account and order pass, the layout visitor flagged 33 nodes in masters and full-height overlays. Its bounds included a 50 px vertical offset. Checks against stored parent-relative coordinates and rendered samples showed no clipping there.
- The Profile search references are browser captures. The other account and checkout examples are design exports. Verify saved data and test payments in the application.

## What changed

At 1366 px the current desktop promotion and chip rows push the first product image down to about 760 px. At 390 px the same page presents two ways to sort before the first product at 366 px. The proposed layout starts media at 212 px on desktop and 262 px on mobile. Keep browse, filter and search state when switching width. The eight-item desktop page illustrates the layout. Page size stays configurable.

| Reference observed in Chrome | Decision for ProjectX |
| --- | --- |
| [JuJuBit FDM](https://jujubit.ai/collections/fdm) puts filter and sort together above square photos after the welcome dialog closes. | Keep two controls, square media and a visible search field. Let people browse before asking for email. |
| [Napoleone Joyas](https://napoleonejoyas.co/products/cadena-rustica-granada-116-45g-65cm-7-2mm-oro-amarillo-18k-160486) pairs a large photo with a specific product title, SKU, price and purchase controls. | Lead with the actual item and price. Show the thumbnail rail only when the item has distinct views. |
| [Amazon deals](https://www.amazon.com/events/lastminutedeals?ref_=nav_cs_gb_bau&language=es) keeps search prominent, groups categories and places a quick action on product tiles. | Expose categories and counts in a rail or sheet. Place quick add beside the price so it never covers the product. Use sale information only when supported by data. |

The supplied [Mercado Libre results](https://listado.mercadolibre.com.co/dji-avata-3_OrderId_PRICE*DESC_NoIndex_True) returned HTTP 403 at both widths. No layout decisions rely on that page. The narrow Amazon capture served a scaled desktop layout.

## Component contract

| Role | Light | Dark |
| --- | --- | --- |
| Background | `#FFFFFF` | `#0A0A0B` |
| Foreground | `#1A1A1D` | `#FFFFFF` |
| Action | `#0F766E` | `#5EEAD4` |
| Text on action | `#FFFFFF` | `#042F2E` |
| Selected surface | `#F0FDFA` | `#042F2E` |
| Product media | `#F3F5F4` | `#DDE5E2` |

Use the existing Pencil primary and foreground variables. The new shop tokens scope Manrope, media, margins, hit area and animation timing to the buyer. Use a system sans fallback. Set titles at 26–34 px, product names at 14–16 px and tile prices at 18 px. Reserve space for long translated titles. Use the [font license](https://github.com/google/fonts/blob/main/ofl/manrope/OFL.txt) when bundling Manrope.

- Use 16 px phone margins and two columns at 390 px. Collapse to one when the text or controls would clip. Check 320 px and 200% zoom. Fit the whole object inside a 1:1 image well. Keep image dimensions stable during loading.
- Use one search landmark, one sort control and a single keyboard-accessible filter sheet on phones. Put query, category and page in the URL. Preserve the originating tile on Back. Keep network failures distinct from an empty result.
- Maintain a 44 px hit area and visible focus. Quick add changes to a check for 140 ms of transition, with a live cart announcement. Preserve the item and offer retry on failure. Open a drawer over 220 ms with ease-out, move focus into it and restore focus on close. Under reduced motion skip all movement and show the final state immediately.
- Keep quantity and Add to cart together. Reserve room for safe-area insets under the sticky phone action. Show only sourced variants, reviews, discounts and availability. The seeded model metadata is optional. Keep source credit accessible.
- Show the subtotal separately from pending shipping. Hide the entire summary and checkout when empty. Guest checkout should preserve the basket through authentication.

## Review sequence

1. [Buyer foundations](https://github.com/proyecto26/projectx/issues/74) in Storybook, scoped to the buyer.
2. [Catalog](https://github.com/proyecto26/projectx/issues/75) and [detail and cart](https://github.com/proyecto26/projectx/issues/76) can proceed in parallel once those interfaces are agreed. Track the underlying behavior separately in #63–#68, #70 and #72.
3. Run [the purchase flow](https://github.com/proyecto26/projectx/issues/69) on Safari and Chrome with the same product. Check both themes, long labels, missing images, keyboard and reduced motion.

## Media credits

The ten unmodified catalog thumbnails are from [NVIDIA SimReady Assets](https://huggingface.co/datasets/nvidia/simready-assets) via [the pinned GLB dataset](https://huggingface.co/datasets/codepawl/simready-glb/tree/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The list below maps preview files to the [seed catalog](../../../packages/db/prisma/catalog/catalog.json).

- [110.webp](media/110.webp) · Hard hat · [NV-6ZLH86](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/ppe_helmet_hardHat_a01.webp)
- [115.webp](media/115.webp) · Table tennis paddle · [NV-NE926M](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/misc_toy_pongPaddle_bat_a01.webp)
- [117.webp](media/117.webp) · Glass marble · [NV-1BHRVCU](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/toy_marble_a01.webp)
- [75.webp](media/75.webp) · Adjustable wrench · [NV-1I4TIU3](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/handTool_wrench_adjustable_a01.webp)
- [77.webp](media/77.webp) · Cordless drill · [NV-165QGLD](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/powerTool_drill_a01.webp)
- [78.webp](media/78.webp) · Angle grinder · [NV-M54JK9](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/powerTool_grinder_a01.webp)
- [80.webp](media/80.webp) · Digital multimeter · [NV-9SB9A1](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/testingTool_multimeter_digital_b01.webp)
- [81.webp](media/81.webp) · Kettle · [NV-1IMKXDJ](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/kitchenware_kettle_a01.webp)
- [86.webp](media/86.webp) · Coffee mug · [NV-13S3TRI](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/dishware_mug_coffee_a01.webp)
- [95.webp](media/95.webp) · Alcohol marker set · [NV-ACVIOY](https://huggingface.co/datasets/codepawl/simready-glb/resolve/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188/thumbs/stationery_marker_alcohol_box_a01.webp)
