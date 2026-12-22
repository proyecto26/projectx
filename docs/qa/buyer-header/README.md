# Shared buyer header checks

I used #90 as the parent to preserve Profile search. This diff applies the existing Home header to the administrator and checkout routes. The product query belongs to the catalog. An order search such as `/admin/orders?search=Mika` must leave the product search empty.

## Local results

- I ran `pnpm turbo run build --filter=web...`, `pnpm turbo run typecheck --filter=web` and Biome on this branch. All passed.
- I applied the application changes from #91 (`6f3b198`) and #92 (`3814e85`) to a disposable copy of #90 (`e797a6c`) plus this header. The Web, Auth and Order builds and web typecheck passed. The combined Order suite passed 74 tests after I allowed its local ephemeral Temporal server to start.
- I also applied the storefront source and public assets from the staging branch at `41e1ca6` to that copy. I reran builds, typecheck and browser checks. Staging itself was unchanged.

## Player 2 walkthrough

Use the combined buyer UI with an isolated signed-in session. I tested Chromium at 390×844 with touch and 1440×960. I used local HTTP fixtures for these layout checks. The separate API, persistence and payment evidence is in [#90](https://github.com/proyecto26/projectx/pull/90), [#91](https://github.com/proyecto26/projectx/pull/91) and [#92](https://github.com/proyecto26/projectx/pull/92).

1. Open the dashboard and filter orders by customer. The Home header stays visible and its search stays empty.
2. Open order history and the summaries for confirmed, cancelled and failed orders. Check the correct title and a single buyer header with no document overflow.
3. Open Profile and search for marble. Mobile uses the search dialog and desktop uses the inline field. Open Glass marble, add it, open the drawer and proceed to checkout. I saw the expected checkout URL at both sizes. This navigation check ends before payment.
4. Repeat on physical devices when a test environment is available. Stripe remains disabled in staging.

[Dashboard](dashboard.png) · [Orders](orders.png) · [Confirmed order](confirmation.png)
