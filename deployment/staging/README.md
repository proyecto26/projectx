# Private auth staging

Use this stack for a controlled login test. The auth image builds the current checkout. PostgreSQL has a dedicated volume, and the Temporal development server keeps workflows in memory. Restarting Temporal discards active logins. This stack does not run the storefront, payment services or a production Temporal cluster.

## Coolify

Create a separate staging environment and a [Docker Compose application](https://coolify.io/docs/applications/builds/docker-compose) from the Git revision under test. Set the base directory to the repository root and the Compose file to `/compose.auth-staging.yml`. Leave domains, port mappings, shared networks and automatic deployments disabled. Use the container terminal over a protected connection for the test. Check the generated Compose configuration before deploying.

Set these runtime variables in Coolify. Keep secrets out of build arguments and Git.

| Variable | Value |
| --- | --- |
| `STAGING_DB_PASSWORD` | A random hexadecimal password for this volume |
| `JWT_SECRET`, `LOGIN_CODE_SECRET` | Generate each independently with `openssl rand -hex 32` |
| `RESEND_API_KEY` | A sending key scoped to the test domain |
| `EMAIL_FROM`, `EMAIL_FROM_NAME` | A verified sender and a simple display name |

The auth container applies the repository migrations before startup. No seed data or production database connection is needed. Check that all three containers are healthy. In the auth container, run the following to check connectivity without sending mail.

```sh
node -e "fetch('http://127.0.0.1:8081/health').then(r => console.log(r.status))"
```

## Controlled delivery

With permission to send, use a controlled inbox. From the private auth container, POST JSON with `email` to `http://127.0.0.1:8081/auth/login`. A 201 response acknowledges the workflow start. Check delivery in Resend and in the inbox. POST the same `email` and the numeric six-digit `code` to `/auth/verify-code`. Check for a successful response containing a user and an access token. Keep codes and tokens out of command history, logs and review comments.

Follow the [rollout and rollback checklist](../../docs/architecture/README.md#transactional-email-rollout) before switching providers. Stop the staging application after testing.
