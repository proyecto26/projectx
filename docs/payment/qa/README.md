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
