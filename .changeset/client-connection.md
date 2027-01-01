---
"@proyecto26/temporal-workflows": minor
---

`ClientService` uses the `connectionOptions` and the `namespace` of the module, as the worker does. It used to connect without TLS or an API key, so the package didn't work with Temporal Cloud.

Setups that only use `temporal.host` and `temporal.namespace` don't change. If you set `connectionOptions.address` or `namespace` to something else for the worker, the client now uses it too. When `connectionOptions` has no `address`, the worker uses `temporal.host` instead of `localhost:7233`.
