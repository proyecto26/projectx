# Mobile marketplace QA

Use a separate Coolify staging application with `/compose.mobile-staging.yml`. Never point this stack at a production or shared database. Auth runs migrations and the demo seed on startup. The seed creates a demo admin, upserts the sample catalog and discontinues products outside it. Temporal uses disposable development state.

Set `STAGING_WEB_HOST` to the single public hostname served over HTTPS, without a scheme, port or path. The staging entry point uses this exact host for React Router action requests behind TLS termination. It replaces the development origin list. Keep the login form cookie and token checks enabled.

Generate independent random hex values of at least 32 bytes each for `JWT_SECRET`, `LOGIN_CODE_SECRET`, `SESSION_SECRET`, `STAGING_DB_PASSWORD`, `SEARCH_CURSOR_SECRET` and `STAGING_STORAGE_SECRET`. The last two are for search. Changing `SEARCH_CURSOR_SECRET` only ends the open result lists. Set runtime-only `RESEND_API_KEY`, `EMAIL_FROM` and `EMAIL_FROM_NAME` for the staging sender. Use dummy sender values for offline browsing. Order email and payments are disabled. Do not supply live keys.

Run `docker compose -f compose.mobile-staging.yml up -d --build` after setting the environment. The compose file publishes no ports. Route a private, access-controlled HTTPS hostname to `gateway:8080` on this application's network. Keep the database, Temporal and service ports internal. Coolify can rename the gateway with a resource suffix. Check its network alias before configuring the connector.

The gateway allows each visitor 10 requests per second with bursts of 50, and answers 429 above that. Static files don't count. It identifies visitors by `CF-Connecting-IP`, which a caller could forge without Cloudflare in front, so only the connector may reach the gateway. Without the header, the connection's address counts. People behind one address share the limit. `PRODUCT_RATE_LIMIT=false` turns off the limit of the product service, which would count every visitor as one: the web app asks it for all of them.

The gateway overwrites `X-ProjectX-Visitor` with that same address. Keep `web` private and reachable only through this gateway when `FORWARD_GATEWAY_VISITOR=true`. By default web forwards no visitor header. Auth trusts only the `web` peer. Order trusts both `web` and `gateway`, because the browser also calls `/api/order` directly. Each service checks the immediate connection against its own `TRUSTED_VISITOR_PROXIES` list. Missing or invalid visitor addresses, unknown peers and failed lookups count against the connection address.

Auth and order each allow 1000 requests per five minutes per visitor per process. Sending a login code and verifying one each have a separate limit of 10 attempts in five minutes. Check with two test visitors at different addresses. Once the first gets a 429 on the login form, the second should still be able to sign in. Use a disposable mail sink for repeated attempts.

Visitors without an Access session can only open the paths marked as public in the Access application. `/catalog-search` is one of them, for suggestions and "Show more". Keep `/photo-search` behind Access.

The browser calls `/api/product` and `/api/order` through the gateway. Web loaders and login actions use internal service URLs. Check the marketplace, a product detail, login and the cart. Verify the first page reports 117 total products at `/api/product?limit=1` with the current fixture. Track guest checkout and the mobile test matrix in #70 and #69.

## Search

`search` answers text searches as soon as the migrations ran. `embed-image` embeds the catalog images in the background and the images of the image searches, and `embed-text` embeds the text searches. This stack turns on [semantic search](../../docs/ai/search/VISUAL_SEARCH.md#semantic-search) for evaluation. Set `x-semantic` to `"false"` in the compose file to go back to word matching and hide search by photo and similar products. The gateway accepts bodies of up to 10 MB on `/photo-search` only, and 1 MB elsewhere. RustFS keeps the images in the `storage_data` volume on the internal network, as a staging-only choice. `model-fetch` downloads about 320 MB of pinned model files into `model_cache` on the first deployment, which fails without access to Hugging Face. Later ones only check them.

If search is down, browsing keeps working and text searches use the plain product query. The search health check reports indexing without failing for it:

```sh
docker compose -f compose.mobile-staging.yml exec search curl -s http://localhost:8084/health
```

`indexing.status` must be `running` with no `reason`. Search finds the embedding profile itself. Set the optional `SEARCH_PROFILE_ID` only when it reports `profile_ambiguous`. Restarting Temporal erases its state. Search creates its schedules again within a minute and resumes the unfinished images, see [Losing Temporal](../../docs/ai/search/SEARCH_WORKFLOWS.md#losing-temporal).

Count the products with a current embedding, 117 with the current fixture. Each registered profile has its own row:

```sh
docker compose -f compose.mobile-staging.yml exec db psql -U projectx -d projectx -c "
SELECT e.profile_id, count(*) FROM product p
JOIN product_asset l ON l.product_id = p.id AND l.role = 'thumbnail' AND l.source_image_url = p.image_url
JOIN asset a ON a.id = l.asset_id AND a.status = 'embedded' AND a.deleted_at IS NULL
JOIN asset_embedding e ON e.asset_id = a.id AND e.ingest_generation = a.ingest_generation
GROUP BY e.profile_id"
```

## Stop and test

To stop the environment, stop its dedicated connector and application. Keep the volumes for retesting. Disable the corresponding DNS route before removing its access policy.

After building the web app, run `cd apps/web && node --test staging.test.mjs` to check forwarded form requests and the handling of a 429 against a local test endpoint without sending a login email.
