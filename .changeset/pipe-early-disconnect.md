---
"@proyecto26/temporal-workflow-client": patch
---

`pipeWorkflowResponse` resolves and cancels the response when the client disconnected before it was called, for example while the endpoint checked who owns the workflow.
