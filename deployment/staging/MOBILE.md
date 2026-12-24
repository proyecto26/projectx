# Mobile marketplace QA

Use a separate Coolify staging application with `/compose.mobile-staging.yml`. Never point this stack at a production or shared database. Auth runs migrations and the demo seed on startup. The seed creates a demo admin, upserts the sample catalog and discontinues products outside it. Temporal uses disposable development state.

Set `STAGING_WEB_HOST` to the single public hostname served over HTTPS, without a scheme, port or path. The staging entry point uses this exact host for React Router action requests behind TLS termination. It replaces the development origin list. Keep the login form cookie and token checks enabled.

Generate independent random hex values of at least 32 bytes each for `JWT_SECRET`, `LOGIN_CODE_SECRET`, `SESSION_SECRET` and `STAGING_DB_PASSWORD`. Set runtime-only `RESEND_API_KEY`, `EMAIL_FROM` and `EMAIL_FROM_NAME` for the staging sender. Use dummy sender values for offline browsing. Order email and payments are disabled. Do not supply live keys.

Run `docker compose -f compose.mobile-staging.yml up -d --build` after setting the environment. The compose file publishes no ports. Route a private, access-controlled HTTPS hostname to `gateway:8080` on this application's network. Keep the database, Temporal and service ports internal. Coolify can rename the gateway with a resource suffix. Check its network alias before configuring the connector.

The browser calls `/api/product` and `/api/order` through the gateway. Web loaders and login actions use internal service URLs. Check the marketplace, a product detail, login and the cart. Verify the first page reports 117 total products at `/api/product?limit=1` with the current fixture. Track guest checkout and the mobile test matrix in #70 and #69.

To stop the environment, stop its dedicated connector and application. Keep the database volume for retesting. Disable the corresponding DNS route before removing its access policy.

After building the web app, run `cd apps/web && node --test staging.test.mjs` to check forwarded form requests without sending a login email.
