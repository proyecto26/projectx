# Admin order checks for #86

I ran these checks on an isolated PostgreSQL database with the catalog seed and a local Temporal development server. The Nest testing module used the order application, its global prefix and validation pipe, and local JWTs. I substituted Stripe and email providers. I used signed QA sessions for the built web app. No external payment, login email, staging configuration or deployment was involved.

## Reproduce

1. Use an isolated migrated database and an active account with the seeded Admin role. Use a separate buyer without that role for denial checks.
2. Prepare three confirmed orders with completed payments of $35 each and nine failed orders. Each paid order contains two items priced at $12.50 each at purchase plus $10 shipping. Use a different current product price. Start two pending orders through the local workflow with a simulated cancellable intent.
3. Run `pnpm turbo run build typecheck --filter=web... --filter=order...` and `pnpm --filter order test --runInBand --testPathPatterns='app/'`. I saw 14 successful Turbo tasks and 32 passing Jest tests. Biome passed on changed sources.

## HTTP results

I used the common prefix `/order/orders/admin`. Every method returned 401 without authentication and 403 for the buyer.

| Request as administrator | Observed |
| --- | --- |
| GET stats | $105 revenue, $35 paid average, one customer |
| GET counts | 14 total, two pending, three in progress, none delivered |
| GET list | Combined buyer search, status, page and limit returned the expected reference. Invalid status, malformed page and limit above 100 returned 400. |
| GET :id | $25 subtotal at the purchase price. An absent order returned 404. |
| PATCH :id/status | Shipping persisted on a fresh read. Repeating the transition, skipping ahead or setting a payment outcome returned 400. |
| POST :id/cancel | 400 for a confirmed order. The pending workflow accepted the signal with 202 and a fresh read showed Cancelled. |

## Browser results

I used Chromium at 390 × 930 with touch emulation and 1440 × 930. On both layouts I opened Dashboard, followed Manage orders, filtered by reference and status and opened an order. I marked a different order shipped and delivered at each width. After each action I reloaded and checked the API. The status persisted. Page width stayed within the viewport. A non-admin signed session saw the 403 screen. The print popup contained the shipping label on both layouts. On mobile I also confirmed cancellation of the second pending order and verified the terminal state after reload.

I captured the admin content area using synthetic records after the checks. Physical phones, printer output and production payment integrations remain outside this local run. The shared buyer header is tracked separately from this branch.

| Mobile | Desktop |
| --- | --- |
| ![Mobile dashboard](admin-390-dashboard.png) | ![Desktop dashboard](admin-1440-dashboard.png) |
| ![Mobile order](admin-390-detail.png) | ![Desktop order](admin-1440-detail.png) |

## Cancellation after workflow closure · review round 2

I reproduced the uncaught signal error on the original revision. The regression lives in `apps/order/src/app/app.service.cancel-order.spec.ts`. Run `pnpm --filter order test --runInBand --testPathPatterns=app.service.cancel-order.spec.ts` to check the closed workflow, unrelated service failure, ownership and successful signal cases.

I also exercised the Nest cancellation endpoint against an isolated Temporal test server. I supplied a pending order and an owned handle and replaced the guards for this focused test. A signal to the open workflow returned HTTP 202. After terminating the workflow, the same request returned HTTP 400 with “Order workflow is closed”. This uses the existing admin form’s refusal message. It neither updates the order directly nor claims the payment was cancelled.

I ran the Web and Order build, lint, typecheck and test tasks. All 32 tasks passed, including 76 Order tests.
