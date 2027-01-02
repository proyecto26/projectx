---
"@proyecto26/temporal-workflow-client": patch
---

`workflowStreamEvents` no longer sends a `finish` event for a workflow that is still running. When Temporal drops the call waiting for new items, the stream closes and the client reconnects, instead of treating the workflow as finished.
