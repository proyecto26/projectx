# Order email previews

I opened the built preview routes in Chromium and WebKit at 390, 768 and 1440 CSS px. Each rendered the expected order number, message and link to `/order/123/summary` without horizontal scrolling. Only the confirmation included a paid total. An unknown template returned HTTP 404. I checked the refund email later, in Chromium only.

| Preview | 390 px | 768 px | 1440 px |
| --- | --- | --- | --- |
| `/email/order_success` | [Phone](chromium-success-390.png) | [Tablet](chromium-success-768.png) | [Desktop](chromium-success-1440.png) |
| `/email/order_failed` | [Phone](chromium-failed-390.png) | [Tablet](chromium-failed-768.png) | [Desktop](chromium-failed-1440.png) |
| `/email/order_cancelled` | [Phone](chromium-cancelled-390.png) | [Tablet](chromium-cancelled-768.png) | [Desktop](chromium-cancelled-1440.png) |
| `/email/order_refunded` | [Phone](chromium-refunded-390.png) | [Tablet](chromium-refunded-768.png) | [Desktop](chromium-refunded-1440.png) |

The sample order contains two $22 marbles and one $28 hard hat. The $72 subtotal plus $10 shipping and $4.50 tax produced a receipt for $86.50. No customer data, live messages or charges were involved. Inbox rendering and delivery remain untested.

## Delivery checks

Run `pnpm turbo run build --filter=order --filter=web` followed by `pnpm --filter order test --runInBand`. The Temporal tests use a local test server and simulated activities to check settlement, duplicate events, delivery retries and replay. The activity tests use fixture records to check the provider key and receipt, including prices recorded at purchase.
