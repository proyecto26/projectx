# Buyer checkout QA · #69

I ran the local web build and Order API against a disposable PostgreSQL database with 117 seeded products and a separate Temporal development server. I used the development origins on loopback. A production CSP correctly blocked the separate localhost port. I left staging and its disabled payment settings unchanged.

## Reproduce

1. Use an isolated database and Temporal namespace with the project's UserId and Email attributes. Seed the catalog. Check the Stripe sandbox using test keys and a balance response with `livemode: false`. Keep email delivery off.
2. Run `pnpm turbo run build --filter=order... --filter=web...`, `pnpm turbo run typecheck --filter=web` and `pnpm --filter order test --runInBand`. I saw successful builds, type checking, 69 passing tests across 10 suites and a clean Biome check of the changed sources. The Temporal suite needed network access to obtain its ephemeral server.
3. Start Order and Web locally. Sign in as a fixture shopper. Add one Glass marble (product 117) and start a new checkout for each row below. I populated browser cart storage directly and used a local test session. For a separate guest check, I used a local auth stub to verify the six-digit code form returned to the original checkout after login.
4. Forward Stripe sandbox events to the local Order webhook. For this run I retrieved the actual Stripe test events for the matching intent and charge, signed them with a disposable local webhook secret and sent them to `POST /order/webhook`. The successful and declined events returned 200. I did not test external delivery to a public webhook.
5. Refresh the receipt and open `/orders`. Check the status and amounts against PostgreSQL. Test a different buyer and the legacy confirmation URL. Use [Stripe test methods](https://docs.stripe.com/testing) only.

## Observations

One item cost $22.00. Shipping was $10.00. Order, payment and Stripe agreed on USD 32.00 for all four test orders. Each row had a single item and one payment. No live charges or emails.

| Local order | Test | Browser and database result |
| --- | --- | --- |
| 1 | Mobile, decline with `pm_card_chargeDeclined` through the test API. Retry through Stripe Elements using the test Visa ending in 4242. | The decline was visible after reopening checkout. The same intent succeeded for 3,200 cents. The summary went from pending to confirmed after event replay. Payment completed. |
| 2 | Mobile, press Cancel order. | Stripe cancelled the intent. Order remained cancelled after reload. Payment was recorded as failed, the existing enum has no cancelled state. |
| 3 | Mobile, terminal decline with `pm_card_visa_chargeDeclinedStolenCard` through the test API. | The order closed as failed, with no retry on that intent. The failure persisted after reload. |
| 4 | Desktop, pay through Stripe Elements with test Visa. | The browser returned to the clean receipt URL. The payment completed and the order changed from pending to confirmed. |

A second buyer saw an empty history and received HTTP 404 for order 1. All three outcomes and refreshed history had zero document overflow at 390 × 844 and 1280 × 844 in Chromium. Supplying a successful redirect parameter could not turn a cancelled or failed order into a confirmation.

| Outcome | Mobile | Desktop |
| --- | --- | --- |
| Confirmed | [390](order-390-1.png) | [1280](order-1280-1.png) |
| Cancelled | [390](order-390-2.png) | [1280](order-1280-2.png) |
| Failed | [390](order-390-3.png) | [1280](order-1280-3.png) |

Pending for #69 and #70 are real device checks, the full discovery path, real login code delivery and expiry, and verification against a deployed sandbox with an independently delivered webhook. No payment configuration changes or deployments were made.

## Summary read failures · review round 2

I reproduced the generic 503 screen before the fix. I tested the built checkout route with a local signed session, development origins and HTTP fixtures. Neither test used Stripe.

1. Open a checkout whose status lookup returns a pending order with an ID and a fixture client secret.
2. Return HTTP 503 from the order summary at 390 × 900, then delay the response beyond the four-second read timeout at 1440 × 900.
3. Check that “Checkout unavailable” appears inside the existing layout, without an upstream message, stack trace or payment form. Follow **Order history** and verify that `/orders` opens.

Both Chromium runs passed. Each made one summary read and no order or payment writes. Neither layout overflowed. The Web, Order and database checks passed all 32 tasks including 69 Order tests.

[Mobile recovery](checkout-unavailable-390.png) · [Desktop recovery](checkout-unavailable-1440.png)

## Checkout session recovery · #70

I reproduced the failure on #92 at `5691dca`. The browser still had a signed cookie, but a 401 from the status lookup sent the buyer to an unavailable screen with a history link that also required authentication.

The recovery button submits a CSRF-protected form for the current checkout. It clears the expired cookie and requests a new login using the validated checkout UUID. The login handler reuses its existing relative return path. Recovery never calls a payment endpoint. The expired-session screen skips the cross-document transition to avoid a skipped animation when login replaces the document.

### Run the regression

Run these commands at the repository root with workspace dependencies and the selected browsers available to Playwright. Finish the build before starting either test. To use a separate executable, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` or `PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH`.

```sh
pnpm turbo run build --filter=web... --force
node --test apps/web/checkout-session.test.mjs
CHECKOUT_BROWSER=webkit node --test apps/web/checkout-session.test.mjs
```

I tested the compiled web routes, browser storage, session cookies and workflow client. The test starts local servers, supplies fixture responses for authentication and orders, and blocks external browser requests. The mock API accepts a test code. No email, charge or real order is created.

| Scenario | Expected result at 390 × 844 and 1440 × 844 |
| --- | --- |
| Guest with a cart | Login returns to the same UUID. One creation succeeds. |
| 401 during lookup | The cart remains available through login. Only the renewed session starts the order. |
| 401 during order creation | The first attempt is rejected. The next attempt uses the same UUID and items. Exactly one creation succeeds. |
| 401 during summary read | Login resumes the existing order without another creation request. |
| Missing order with one item | One order starts and the receipt survives refresh. |
| Missing order with empty cart | Checkout stays unavailable. No order starts. |
| 503 during lookup or summary | A read failure stays distinct from a login failure. No order starts. |

All 16 scenarios passed in Chromium and again in WebKit. The 401 cases also check that invalid CSRF submissions return 403 and the recovery form fits the viewport. The tests fail on uncaught page errors. Physical devices, real login delivery and external payment events remain separate checks under #69.

The first fixture kept the event stream open with a comment alone. In WebKit, reloading a receipt before the first event triggered a fallback status request during navigation. The fixture now sends the initial order state, matching `streamOrderStatus` in the Order service. I used the locally cached WebKit build 2158 with Playwright Core 1.57.0 for this additional run. The workspace driver could not open a page with that older browser. I left the project dependencies unchanged.

I repeated the 16 cases on a disposable combined copy with the buyer header in #93, the admin changes in #91, and the storefront source and public assets from staging at `41e1ca6`. These screenshots show the combined layout. The standalone branch inherits the header from #92.

[Mobile recovery with the buyer header](session-390.png) · [Desktop recovery with the buyer header](session-1440.png)
