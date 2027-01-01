---
"@proyecto26/temporal-workflow-client": patch
---

A session stopped, unmounted or removed while its cancellation waits for the backend stays that way. It used to be followed again once the backend answered, and a removed workflow came back to the client.
