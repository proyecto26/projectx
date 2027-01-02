---
"@proyecto26/temporal-workflow-client": patch
---

`createFallbackTransport` calls `start` and `cancel` on the primary transport, so transports written as classes keep their state.
