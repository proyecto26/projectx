# Admin screen migration

Use the desktop and mobile frames in ProjectX-Design.pen as functional references for #175. Only include a destination in the navigation when a route can load its data. The responsive navigation uses four direct links below 1024 px and a side rail on larger screens.

## Routes and API consumers

| Screen and Pencil frames | Consumer | Calls and scope |
| --- | --- | --- |
| Sales · qswBA, e135l | /admin | GET /order/orders/admin/stats and /list with limit 5. #252 adds a UTC trend and order state breakdown to the same reads. |
| Orders · ujsVz, l7I3S | /admin/orders | GET /order/orders/admin/counts, /list and /:id. Detail actions use PATCH /:id/status and POST /:id/cancel, /:id/refund and /:id/refund/check under that prefix. |
| Catalog · ctw2r, ozSjL | /admin/products | GET /product/admin/products and /:id, POST collection and PUT /:id. #253 connects PATCH /:id/status. Copy uses detail and create. |
| Customers · MCC7U, 37K4U | /admin/customers | GET /order/customers/admin and /:id list buyers with orders and show paged history. Order links reuse /admin/orders?order=ID. |

The storefront checks HEAD /order/orders/admin/access for menu visibility. Each service checks access independently. The admin layout uses the root store configuration and makes no new requests for counts or identity.

## Next screens

- #247 connects the order queue to filters while preserving detail and refund actions. Track fulfillment separately in #158.
- #248 adds product performance and comparable periods using paid order lines (mbCUt, jhZEk). Traffic and conversion require additional data.
- #249 shows effective public settings (olthv, 9SCfX). Deployment configuration stays read-only.
- #250 links alerts to actionable order filters (eCOxJ, JRY0n). Avoid storing a second copy of order state.

The template has no stock ledger. Availability is a catalog status. Keep supplier, warehouse and store-specific workflows outside this migration.

## Browser verification

Build web from the repository root. Run the relevant tests with both SEARCH_BROWSER=chromium and SEARCH_BROWSER=webkit. Each suite starts the built app against local HTTP fixtures. Browser evidence covers 390, 768 and 1440 px. It does not certify a deployed service or physical device.

- admin-navigation.test.mjs checks keyboard navigation, active links, theme persistence and horizontal overflow.
- customers-admin.test.mjs covers directory filters, history, empty results and access errors.
- admin-dashboard.test.mjs (#252) checks the UTC range switch and order links.
- catalog-admin.test.mjs (#253) exercises edits and availability changes.
- refund.test.mjs covers refund actions and recovery.
