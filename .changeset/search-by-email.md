---
"@proyecto26/temporal-workflows": patch
---

`getWorkflowExecutionByEmail` takes the email as a string and quotes it in the query. It used to take a number, and a query with an email was not valid.
