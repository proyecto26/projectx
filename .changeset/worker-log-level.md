---
"@proyecto26/temporal-workflows": patch
---

The worker's log entries keep their level in the NestJS logger, so the warnings and errors of Temporal appear at the default level, with the reason of a failure. They were all written as `debug`. `app.logLevel` also understands `verbose`, `log` and `fatal`.

These entries include the workflow ID and what your workflows log. If yours hold personal data, change them before updating.
