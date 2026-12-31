# Visual search: design

Status: in progress. Progress is tracked in the checklist at the end. Supersedes the CLIP / Wolt approach in [IMAGE_SEARCH.md](IMAGE_SEARCH.md) and [VECTOR_SEARCH_CONF.md](VECTOR_SEARCH_CONF.md).

## Review of the old example (snappr/projectx-search)

Exists: `tools/data_ingest/ingest.py` (Wolt CLIP dataset -> MinIO + COPY into `image`), `Dockerfile.postgres` (pgvector 0.8.0 from source), init SQL with postgis/pg_trgm/vector. `apps/search` is a stub. Not ported as is:
1. `minio/minio:latest` can no longer be pulled (MinIO CE archived Feb 2026). Replaced by RustFS 1.0.5, local only.
2. `minio-setup` hardcodes `minioadmin`, uses deprecated `mc config host add` / `mc policy set`, and makes the whole bucket public.
3. pgvector built from source; the PGDG package `postgresql-17-pgvector` is enough.
4. ingest.py is not idempotent or resumable, drops failures, stores everything as `image/jpeg`, disables TLS checks, writes vectors as JSON text.
5. Wolt vectors are CLIP ViT-B/32 (512-d); every image has to be re-embedded with the query model.
6. `image` table: no unique external id, no ANN index, no model/version, no hash, no product link, no status.
7. Search as a workflow adds latency to the KPI path. Search is a plain request; workflows only for ingestion, deletion, batch indexing and reconciliation.

## Decisions (user, 2026-11-13)
- Images: thumbnails of the three HF 3D datasets the catalog uses (whole datasets, CC0 / CC BY), a ~100k top-up with an open product-photo dataset is deferred.
- S3: RustFS pinned (MinIO images unavailable), local dev only; code uses plain S3 (AWS SDK v3 / boto3), swappable by config.
- Start with the [3D catalog](../../../packages/db/prisma/catalog/catalog.json) and review each search step before starting the next.

## Schema (authoritative; migrations follow this section only)

| Table | Columns | Keys and indexes |
|---|---|---|
| `embedding_profile` | id, model, model_revision (HF commit), dims (768 in v1), dtype (`q4`), runtime (`transformers.js@<version>`), document_template (`image` in v1), query_prompt, image_token_budget, created_at | unique (model, model_revision, dims, dtype, runtime, document_template); settings can't change in place (a conflicting registration is an error); v1 holds a single row; the table exists so stored vectors record what produced them |
| `asset` | id, source, external_id, sha256, storage_key `assets/<asset id>-<generation>-<sha256>.<ext>` (unique; both **nullable** until published), content_type, bytes, width, height, colors text[], origin_url (nullable; set for URL and dataset ingestion), staging_key (nullable; set for uploads and during staging), ingest_generation int, admission_key (the idempotency key of the admission that started the current generation), attempts, next_attempt_at, deleted_at (tombstone), content_revision, replaced_from_generation (the generation a content replacement started from), stored_at (when the current generation's bytes were stored; kept when a later step fails), error_code (closed set), see [EMBEDDINGS_SERVICE.md](EMBEDDINGS_SERVICE.md), source_url, license, credit, name, description, tags, metadata jsonb, status `admitted / stored / embedded / failed`, error, created_at, updated_at | unique (source, external_id); unique storage_key; GIN on colors |
| `asset_dispatch` | asset_id (FK asset, cascade), ingest_generation, dispatch_id varchar(128), created_at | PK (asset_id, ingest_generation, dispatch_id); one row per counted dispatch, deleted when the generation changes (see EMBEDDINGS_SERVICE.md, Failures) |
| `asset_embedding` | asset_id (FK asset, cascade), profile_id (FK), input_revision, ingest_generation, embedding `halfvec(768)`, created_at | PK (asset_id, profile_id); HNSW `halfvec_cosine_ops` |
| `product_asset` | product_id (FK product), asset_id (FK asset, cascade), role `thumbnail / gallery`, position, source_image_url (the product URL this link was ingested from) | PK (product_id, asset_id, role); partial unique (product_id) where role = `thumbnail` |
| `search_session` | id (uuid), profile_id, mode `vector / hybrid / lexical`, query_hash, results jsonb (ranked products with nullable thumbnail identity and the score breakdown below, at most 200), partial, created_at, expires_at | index on expires_at (cleanup) |
| `query_upload` | key, created_at, expires_at | index on expires_at |
| `search_state` | key, value jsonb, updated_at | PK key (reconcile watermark) |
| `product` (existing) | + `search_text` text and weighted `search_document` tsvector kept by a shared `BEFORE INSERT OR UPDATE` trigger (`name || ' ' || coalesce(description, '')`; Prisma 7 can't model a generated column without drift) | GIN on search_document, GiST `gist_trgm_ops` on search_text (supports `<->` KNN ordering; GIN only supports filtering) |
| `asset` (repair) | + attempts, next_attempt_at | index on (status, next_attempt_at) |

Status meanings: asset `admitted` (row created before anything is downloaded or hashed; `storage_key` null until publication; `origin_url` and/or `staging_key` say where the bytes come from), `stored` (key published, object written and validated), `embedded` (current embedding for every maintained profile), `failed` (error set, `storage_key` may be null; retried by `repairAssets`). Every entry point (upload, URL, dataset batch, reconcile) starts by upserting the `admitted` row: an upload first writes its bytes to `staging/<uuid>` and records `staging_key`; URL and dataset rows record `origin_url`. Repair resumes from whichever reference is present. Staging objects are deleted only after publication commits (the copy to `assets/` exists) or after a terminal validation failure (not an image, too large, undecodable); transient failures keep them. The staging retention backstop (7 days) is longer than the repair window (5 attempts with exponential backoff, under 24 h), and repair marks an upload `failed` with `staging_expired` if its staging object is gone.

Asset fencing: admission of a new generation increments `ingest_generation` (`UPDATE ... RETURNING`), and that number is an input to every later step: publication, status changes, embedding upserts (`asset_embedding.ingest_generation` is written too), product link attachment, and deletion. Each runs in one transaction that starts with `SELECT ingest_generation, deleted_at FROM asset WHERE id = $id FOR UPDATE`, checks `ingest_generation = $expected AND deleted_at IS NULL`, and only then writes the asset or its child rows (`asset_embedding`, `product_asset`). Admission and deletion take the same row lock before changing the generation, so no write can interleave with them: an embedding computed for generation 1 can't overwrite a generation 2 embedding or recreate one after deletion. Obsolete work finds a mismatch, writes nothing and stops. Lock order everywhere: product row, then asset rows in ascending id. Product deletion (existing code) cascades to `product_asset` only; it takes no asset lock, and asset deletion takes no product lock, so the two can only wait on the same `product_asset` row, never in a cycle. All search-side write transactions retry on deadlock (`40P01`) and serialization failures (`40001`) up to 3 times with jitter; the SQLSTATE is read from the driver error Prisma wraps (`P2010` outside, the original code inside). Integration tests run the interleavings against PostgreSQL with two connections, including product deletion vs asset deletion and product deletion vs thumbnail attachment, and: admission vs embedding write, deletion vs embedding write, deletion vs link attachment, re-admission vs delayed delete. Deletion takes the expected generation as well, so a delayed delete can't tombstone an asset that was re-admitted after it was requested; in one transaction (asset row locked) it sets `deleted_at`, increments the generation, deletes product links and embeddings, and clears the content columns (`storage_key` included), so the old object becomes an orphan for the sweep. Deletion is permanent until an explicit restore: tombstones are kept (they are the suppression record). Reconcile, repair and batch ingestion never admit an asset whose (source, external_id) has a tombstone; reconcile counts such product links in a `suppressed` metric instead. A different source URL is a different external_id and is admitted normally. Restore is a separate API call (`POST /search/assets/:id/restore`, admin only) that clears `deleted_at` and admits a new generation, which re-fetches the bytes from `origin_url`; it is the only path that clears a tombstone. Uploads have no origin and their staging copy is gone after deletion, so they can't be restored (`409 { code: "NO_SOURCE" }`): the user uploads again.

Content replacement is a new generation: publishing a different hash for an asset that already had published content increments `ingest_generation` and `content_revision`, records `replaced_from_generation`, deletes the embeddings, sets status `admitted` and schedules repair (`next_attempt_at`), all in the same locked transaction; `publishObject` returns the key and the generation to continue with. A retry of that same publication (same bytes, from the generation the replacement started from, its result lost in a crash) gets the same result back instead of `stale`; anything else holding the old generation is fenced out, and search sessions detect the replacement through the stored `ingest_generation`. `markStored` and `writeEmbedding` take the `storage_key` the worker processed (it names one set of bytes, so it is the content identity) and reject `content_changed` otherwise; `markStored` is idempotent; `markFailed` takes the `storage_key` the attempt was about (null before publication) and changes nothing once the bytes of the current generation were stored (`stored_at`, which a failed status doesn't erase; pre-publication failures) or the asset is embedded.

Repair invariant: every live asset that isn't `embedded` has `next_attempt_at` set, unless its last failure was terminal (not retryable, or attempts exhausted) and nothing succeeded after it. Admission, restore and content replacement set it (+15 min); `markStored` resets it (+15 min) because stored bytes still need an embedding, whatever a retryable overlapping failure set before; `markFailed` sets the backoff or clears it for terminal failures; only `writeEmbedding` clears it on success; deletion makes the asset not live. A terminal failure after storage is the exception: nothing but success, a new generation or an admin retry changes it (precedence and attempt accounting: [EMBEDDINGS_SERVICE.md](EMBEDDINGS_SERVICE.md), Failures).

Serving rule: admission of a new generation deletes the asset's existing `asset_embedding` rows and sets status `admitted` in the same locked transaction, so an old vector can never be served with new content; the asset is unsearchable until the new embedding is written. Every search query also requires `asset_embedding.ingest_generation = asset.ingest_generation AND asset.status = 'embedded' AND asset.deleted_at IS NULL` (defence in depth; covered by a test that corrupts the generation on purpose).

`product_asset.product_id` is `ON DELETE CASCADE`, so search links never block product deletion. When a product's `imageUrl` becomes null, reconcile removes its thumbnail link (the asset stays in the corpus); the detach locks the product row and does nothing if the product has an image again. Every read of "the product's current thumbnail" uses one predicate: `role = 'thumbnail' AND source_image_url = product.image_url`. A full reconciliation also checks the bytes of an embedded product thumbnail at its existing URL. It runs nightly or on request. Only changed, valid bytes enter a new generation. The minute scan still checks links without downloading identical URLs. See [refreshing a live thumbnail](SEARCH_WORKFLOWS.md#refreshing-a-live-thumbnail).

## Model and embedding profiles

`google/embeddinggemma-2` (Apache-2.0). One 768-d space for text, images and mixed text+image; MRL truncation to 512/256 then re-normalize. Text queries use `prompt_name="SearchQuery"`, images no prefix.

v1 scope:
- The first active profile is image-only (`document_template = image`). Product text is not baked into vectors; it is matched live at query time (see Search). Editing a product's text needs no re-embedding. Mixed document profiles are a later change (they need product-change triggers and a rule for assets shared by several products).
- One profile in v1: canonical 768-d, model pinned to one HF revision. Every stored vector references it, every query uses it. MRL dimension changes, other model revisions, dual-writes and rollback are a separate change ("embedding profile lifecycle") with its own review; the schema already records the profile per vector, so that change starts without migrating existing rows.
- Maintained profiles predicate (used by ingestion, repair and the `stale_embeddings` metric): in v1, the single profile. The later change replaces this one function.

## Content, source and product identity

- Each `asset` owns its object: the same bytes from two sources are two assets and two objects, each with its own attribution. Embeddings are per asset anyway, so sharing objects would only save storage, which is negligible at this scale; a shared, reference-counted blob layer was dropped before release for its locking and GC cost (decision reviewed 2026-11-15). Only images are ingested and embedded; GLB/STL files stay on HF (`product.modelUrl` / `downloadUrls`) and are not stored or indexed (rendering GLB views is a later change).
- No S3 call happens inside a database transaction.
  - Publish (asset row locked, generation checked): same hash as the current content -> keep its key; otherwise record sha256, the new key `assets/<asset id>-<generation>-<sha256>.<ext>` and the metadata on the asset -> commit (the key is now referenced, before the object exists) -> put the object at that key (idempotent, same bytes) -> asset `stored`. Different bytes than the asset already had start a new generation (Content replacement), so the key changes too.
  - Keys are never reused: a key names one generation, and generations only grow, so once an asset leaves a key (replacement, deletion) nothing references it again.
  - Delete asset: as defined under Asset fencing (tombstone, clear the content). No object deletes here.
  - Cleanup is one mechanism, the orphan sweep (scheduled, in the search service): list `assets/` page by page, ask the database which keys no asset holds in any status (`unreferencedObjects`, a fresh read after listing), and delete those whose object is older than 1 day ("not found" counts as done; a database error deletes nothing). The day bounds the publish activity (its timeout and retries are far shorter), so a key reserved by an in-flight publish is always referenced by the time its object is old enough. A replaced or deleted object can go on the next sweep: a results page already rendered may lose that thumbnail, which is accepted (no retention period after retirement is promised).
  - Why no cleanup ledger or per-delete workflow: with never-reused keys, the sweep alone guarantees that no referenced object is deleted and that every orphan (including a late write after cleanup) is eventually removed. A transactional outbox would only add a retention period after retirement, and Temporal timers would still need the sweep as a backstop and can't protect an object from it (reviewed 2026-11-15).

## Storage

- Prefixes: `staging/<uuid>` (private; app deletes on publish or terminal failure, 7-day lifecycle rule as backstop), `assets/<asset id>-<generation>-<sha256>.<ext>` (anonymous read). Uploads and URL downloads go to staging; validation (type sniffing, size, decode) and hashing happen there; publish = server-side copy to `assets/`, then delete staging. Terminal validation failures delete the staging object; transient failures keep it for repair.
- Query images (search by image) are never stored or indexed (decided 2026-12-25): search keeps the upload in memory, sends it to `embed-image` and drops it. The session holds the ranking, so later pages don't need the image, only a digest of it in `query_hash`. The `query/` prefix and the `query_upload` table are unused. Store lifecycle rules (days) on `staging/` are only a backstop, so retention doesn't depend on the store. "Add to dataset" is a separate, explicit action that runs ingestion.
- Env: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`, `S3_PUBLIC_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (compose refuses to start without the credentials, so RustFS never falls back to its default ones). `storage-setup` (AWS CLI) creates the bucket, a bucket policy with anonymous `s3:GetObject` on `assets/*` only, and lifecycle rules: `staging/` 7 days, `query/` 1 day. Verified: `assets/` 200 anonymously, `staging/` and `query/` 403, setup idempotent.

## Temporal payload boundaries

Nothing large crosses Temporal. Workflow and activity inputs/outputs carry ids and keys only:
- Batch child workflow input: up to 500 asset ids with their generations. Activities: `stageAndHash({ assetId, generation })` (TS, returns sha + key), `embedAssets({ items: [{ assetId, generation }], profileId, dispatchId })` (task queue `embeddings-bulk`; single-asset ingestion uses `embeddings-interactive`). The `embed-image` process serves both embedding queues. Search workflows and their other activities run on `search`.
- The embedding activity (contract in [EMBEDDINGS_SERVICE.md](EMBEDDINGS_SERVICE.md)) reads objects from S3 outside the inference permit, embeds one item per permit grant (CPU inference gains nothing from microbatches and a single item bounds a query's wait), writes vectors straight into `asset_embedding`, heartbeats, and returns `{ embedded, failed: [{ assetId, code, retryable }], skipped }` read from the database. Vectors never enter workflow history.
- Limit enforced in code: activity results under 256 KB (well below the 2 MiB payload limit), asserted in tests. A test runs the real batch workflow against the real `embed-image` workers (fake embedder) with a batch of 500.
- Parent: pages the source (cursor in workflow state), starts children with bounded parallelism (e.g. 4), continue-as-new every N pages; progress via a query.

## Inference capacity

The model runs in TypeScript with `@huggingface/transformers` (ONNX, CPU); no Python. Decision, measurements and gates: [EMBEDDINGS_RUNTIME.md](EMBEDDINGS_RUNTIME.md). Two processes from one NestJS image:

- `embed-text`: text-only session, 2 threads, `POST /embed/text` for text queries. Nothing else runs there, so text latency doesn't depend on image work (measured p95 133 ms with image inference saturating 4 threads on the dev laptop; 83 ms with 2).
- `embed-image`: vision + text session, 4 threads, one inference at a time under a priority permit: image and mixed queries (`POST /embed/image`) > `embeddings-interactive` > `embeddings-bulk`, granted per item, starvation-bounded, cancellable, with heartbeats while waiting. Two activity-only `@temporalio/worker` workers in the process.

Gate: text query p95 under 150 ms end to end with ingestion running, re-measured on the deploy target. Fallback: fewer image threads, then bulk ingestion only in `BULK_INGESTION_WINDOW`; the one-minute indexing promise then holds for interactive ingestion only. Image queries take ~7–12 s on CPU (a loading state in the UI). `embed-image` gives up after 20 s and search after 30 s, see [Semantic search](#semantic-search). One image lane embeds ~0.17–0.35 images/s, so the 100k backfill (deferred) is a long, resumable background job.

Degraded modes, explicit in the response (`mode`, `degraded`):
- Text-only or mixed query and `embed-text` / `embed-image` unavailable: lexical-only ranking (lexical branch alone), `mode: lexical`, `degraded: true`. The session stores that ranking, so later pages stay consistent; a new search tries inference again.
- Image-only query and `embed-image` unavailable: `503 { code: "SEARCH_UNAVAILABLE" }`; the UI says image search is unavailable and does not show unrelated browsing.

## Database image and rollout

- `docker/postgres/Dockerfile`: `FROM postgis/postgis:17-3.6`, `apt-get install postgresql-17-pgvector=0.8.7-1.pgdg13+2` (iterative scans need >= 0.8.0; the base image is amd64 only, compose pins `platform`). Same Postgres major (17), so the existing `postgres_data` volume is reused. Upgrading an existing checkout: (1) copy the `OBJECT STORAGE SETTINGS` block from `.env.example` into `.env` (compose refuses to resolve any service without the S3 credentials); (2) `docker compose build db && docker compose up -d db storage storage-setup`; (3) apply the migration through the migration owner, `docker compose up builder` (or `pnpm prisma:migrate` from the host with `POSTGRES_HOST=localhost`). Restarting `db` alone installs the extension binaries but does not create the extensions.
- Migrations install `postgis`, `pg_trgm`, `vector` and `unaccent`. The Prisma schema declares all four. The init SQL stays only for fresh volumes.
- CI: the `database` job builds the image with a plain `docker build` (no layer cache: it is one apt install on top of a pulled base, about half a minute, and an uncached build also catches a pinned package that left the repository) and starts it with `docker run` + a TCP health wait instead of `services:` (services can't build). `prisma migrate deploy` then creates the extensions.

## Search queries

`SearchRepositoryService.searchProducts({ text, vector: { embedding, profileId }, ...filters })` reads both candidate lists in one SQL statement. Omit `vector` for lexical-only results or `text` for image-only results. The caller handles inference failures. A smaller `limit` applies after fusion. The existing `searchProductsByText` method is still the raw trigram lookup.

Each search transaction sets a local five-second statement timeout. The shared Prisma service uses a pool of up to ten connections with a two-second acquisition timeout per instance. A blocked statement and a saturated pool have separate integration tests. These settings do not bound HTTP response time.

Product search scope: the ANN index covers the whole corpus (~100k), while products link to a few hundred or thousand assets, too sparse for HNSW to traverse well. Product search therefore uses an exact scan over linked assets (`asset_embedding` joined through `product_asset` to eligible products, `profile_id = $active`) while that set is under 20k rows (milliseconds at this size). Above that (a later change), linked embeddings get their own projection table with its own HNSW index, maintained in the same transactions as `product_asset` (including cascades); v1 doesn't need it. Step 2 benchmarks the exact path with realistic ratios (100k corpus, 120 to 5k linked). Asset search over the whole corpus uses the full HNSW index.

Eligibility (product `status = 'Available'`, category, license, colors, `min_similarity` where it applies to one branch) is part of each candidate query, never applied after a limit, so limits and expansion only count eligible products.
- Vector candidates (product search): exact cosine over the active profile's embeddings of linked assets joined to eligible products, grouped by product (best score), top 200. No HNSW and no scan budget on this path, so nothing is partial.
- Vector candidates (asset search over the whole corpus): HNSW with `SET LOCAL hnsw.ef_search` (default 200: on the 2,000-asset fixture recall@10 is 0.91 at 100, 0.99 at 200, 1.0 at 400, filtered or not), `hnsw.iterative_scan = relaxed_order`, bounded `hnsw.max_scan_tuples`, filters inside the query, exact re-ordering in an outer query (relaxed order isn't strict), `partial: true` when this path returns fewer rows than requested. That is conservative: it covers the scan budget running out and also a filter that matches fewer assets than requested (Postgres doesn't report which one happened), so the UI says "results may be incomplete", not "search failed". Exact product queries never set it. The repository can measure recall across assets without exposing unlinked images to shoppers.
- Lexical candidates (when there is text), one branch: full-text first, trigram only as its fallback (decided 2026-11-16 with Codex, approve_with_changes 0.95). Full text: `product.search_document`, a weighted `tsvector` (name A, description B) under one `simple` + `unaccent` text search configuration used for both documents and queries (`websearch_to_tsquery`), GIN index; eligible matches ordered by `ts_rank_cd` descending, then product id, top 200. Only when there are zero eligible full-text matches (including a query whose tsquery parses to nothing, e.g. a typo or only stop characters) the branch uses the trigram KNN on `search_text` (GiST, `ORDER BY search_text <->>> $q`, the strict word similarity, so a long description doesn't lower the score), top 200. It keeps matches at least half as similar as the best one. When there is also a vector, it only keeps matches of at least 0.25: RRF gives a weak guess the same say as a good vector match. Without a vector, a weak guess is better than nothing. [Search quality](#search-quality) has the measurements. Trigram never fills up a non-empty full-text list. Its latency at the corpus size is part of KPI 1.
- A product without a current thumbnail embedding can still come from the lexical branch (the exclusion rule applies to the vector branch only), so both branches share one eligibility definition: available product + filters, applied inside each branch before its limit.
- `min_similarity` is a cosine threshold of the vector branch only, applied before its limit; it never rejects a lexical hit.
- Modes: text only → vector branch on the text embedding + lexical branch; text + image → vector branch on the mixed embedding + lexical branch; image only → vector branch only. If inference fails with text present, the response is lexical-only with `degraded: true`; image only with inference down answers `503`.
- Merge: Reciprocal Rank Fusion, unweighted, `k = 60`: each branch gives its candidates unique 1-based ranks (ties broken by product id), `score = 1/(60 + vectorRank) + 1/(60 + lexicalRank)`, an absent branch contributes 0; sort by score descending, then product id; keep at most 200. No per-request weight (`w` is removed). Ranks are scale-free, so cosine, `ts_rank_cd` and trigram never have to be calibrated against each other; relevance tuning (stemming configs, branch weights) waits for the labelled set (step 7).
- Each result carries the fused score, its cosine and lexical score (each nullable), the lexical source (`fts` / `trigram`) and its branch ranks (nullable); the search session stores them with the result, so later pages show the scores of the original ranking.
- Validation: an exact oracle scans every eligible product, computes both branch scores exactly, applies the same fallback, threshold, tie-breaks and 200-row branch cutoffs, then the same RRF; the repository result must equal it (order and score breakdown). Untruncated full-catalog RRF is reported separately as a diagnostic of the cutoff effect; neither measures human relevance (KPI 2 does). Filtered recall@10 of the vector step against exact search stays as before.

## Product search contract (marketplace)

- Ownership: a new `apps/search` (NestJS) owns asset/asset_embedding/profile and the S3 bucket. The product service stays the source of truth for products, prices and availability.
- `POST /search/products` and the vector endpoints return `ProductSearchResponseDto`; the request, limits and error codes are under [HTTP API](#http-api). It does not reuse `ProductListResponseDto`, whose `total` is exact.
- Pagination reads from a search session: the first request computes the full ranked list (at most 200 products) once and stores it in `search_session` (TTL 15 min); later pages slice that stored list, so ranking never changes between pages and nothing is skipped or duplicated, whatever happens to inference in between. A list that fits in its first page is not stored. Each insert deletes up to 100 expired sessions, so there is no cleanup schedule. An expired session returns `410 { code: "SEARCH_EXPIRED" }` and the UI re-runs the search. Each page revalidates its slice: a result scored on its thumbnail is kept only if the asset still has the stored `ingest_generation`, is `embedded` and not deleted, is still the product's thumbnail, and the product is still available (lexical-only results check only the product). Dropped results are counted in `removedSinceSearch`; the order of the remaining ones is unchanged, so a stale score is never shown next to new content. Product rows (price, availability) are read fresh for each page.
- Thumbnails: a score may carry the published `thumbnailKey` of the scored image after revalidation. The web server joins it to `S3_PUBLIC_URL` and returns `thumbnailUrl` alongside the original `imageUrl` for display. The stored copy contains the indexed image bytes at their original dimensions. If that copy fails to load, the card retries the product image once. Lexical hits without a scored image keep the product URL. A missing public URL has the same fallback.
- The marketplace exposes only linked images of eligible products. A public thumbnail origin authorizes image display in the browser. It grants no right to enumerate assets. Use an origin that exposes only published catalog images. Leave `S3_PUBLIC_URL` unset for a private bucket. Query uploads, page images, staging keys and unlinked assets stay outside the storefront response.
- The marketplace has no general asset endpoint or shopper debug panel. Unlinked images have no purchasable product. Responses omit `coverage` because a global index count would ignore the shopper’s filters. Operators can check worker status at `/health` and use the [quality scripts](#search-quality) to investigate timing and ranking.
- Set `S3_PUBLIC_URL` on web to a browser-accessible HTTPS bucket URL, including its path, e.g. `https://images.example.org/projectx-assets/`. Only its exact origin is added to `img-src`. HTTP is allowed for loopback development. Credentials, query strings and fragments are not supported. Keep the storage API private and restrict anonymous reads to `assets/*`. Mobile staging leaves this setting empty until a public asset origin is available.
- Search results use "load more" (cursor) in the UI; numbered pages with an exact total stay for plain browsing on `/product`. It searches only assets linked through `product_asset` (see Search queries). `totalEstimate` is the session's list length, capped at 200 with `totalIsCapped`.
- The marketplace loader and the `useProductSearch` hook use it for text, photos and similar products; `useProducts` and `/product` stay for plain browsing. The browser only calls the web routes `/catalog-search` (first page, next page, header suggestions) and `/photo-search`. `SEARCH_API_URL` is optional: when it is unset, or the first page fails, that route answers from `/product?search=` with `degraded: true`, and the later pages of that list stay on `/product`. A failed cursor never changes backend: the shopper can retry it, and an expired or unknown one (410) runs the search again. Price sorting applies to the entire result set. Product sorts browsing and fallback matches in PostgreSQL before pagination. For a paged search, Web sends the first cursor and `reorder` to start a separate price-ordered view of the same hits, preserving the recommended cursor, category, scores and search limits. It skips inference and keeps the original upload in the tab. Later pages use only the new cursor. Equal prices use ascending product ID. A fully loaded list can be reordered in the browser without another request.
- Indexing lifecycle, owned by `apps/search`, with no calls from the product service or the seed: `seedCatalog` stays database-only (no Temporal dependency; the db integration tests keep running without it). The [workflow design](SEARCH_WORKFLOWS.md) defines the minute reconciliation window, durable retries and nightly full scan. Availability is joined at query time. Startup (owner decision 2026-11-16, YAGNI/KISS for the MVP): one `search` process runs HTTP and its Temporal worker; text search is ready with only the database (revised 2026-12-25); the worker starts in the background, retries until its profile and Temporal are available, and `/health` reports it apart. A worker that dies stops the process so the restart policy recovers it, and SIGTERM drains requests and activities. It registers its schedules idempotently (step 4.2), so a restarted or new instance resumes the work (Temporal keeps the workflow state). While Temporal is down, text search keeps working and indexing waits. Search adds no new dependency to browsing or orders: if the search service or its embedding process is down, `/product` browsing and checkout keep working (orders already depend on Temporal; a Temporal outage affects them regardless of search). Search's dependencies stay confined to it: nothing is added to `builder`, the shared health check, product, order or the plain marketplace loader, and step 5 verifies browsing and checkout with search stopped.
- Search by photo and similar products in the storefront show only while `SEARCH_API_URL` is set and `SEARCH_SEMANTIC_ENABLED` is true in the web app too. Search by photo needs a signed-in shopper: `/photo-search` answers 401 without a session, and the camera button is a link to `/login`. With a session, the camera uses any words already in the search box and opens `/marketplace?photo=<id>` with an optional `search` parameter. The shopper can refine the search under the preview, clear the words to rank by photo alone, or remove the photo to keep searching by text. Both actions keep the category. The photo stays in the memory of the tab, so after a reload the page asks for it again, and an expired list sends it again. Signing in or out drops it. The browser asks `GET /photo-search` before each upload, so an open tab does not send it once semantic search is off. The browser posts the bytes to the web route `/photo-search` with optional `category` and `search` parameters, with the photo as the whole body and its type as `Content-Type`. The route takes at most 10 MiB in 60 seconds, eight uploads and two searches at a time per web instance (`429` beyond that), waits 35 seconds for search and stores nothing. "Find similar products" on the product page opens `/marketplace?similar=<product id>`, a normal link rendered on the server, whose first page `/catalog-search?similar=` can also answer. The web app preserves 404, 409, 413, 415 and 422 errors from search. Other search service failures give `503`. When inference fails for a photo with words, the service can still rank by text. The page explains the fallback and offers a retry. Every list whose `mode` isn't `lexical` hides `totalEstimate`, which doesn't count matches there.
- Photo upload slots: each web instance allows one active photo per account across sessions and tabs, including the wait for inference. A second upload gets `429` before its body is read. The key is the positive user ID from the signed session. Guests and sessions missing a token or valid ID get `401`. Forwarding headers do not affect this limit. Shoppers sharing an address have separate slots but still share the gateway request rate. The web app keeps active IDs in memory only and releases them on completion, refusal, disconnect or timeout. It logs neither the IDs nor the photos.
- A signed-in shopper can submit a product link through the existing search field. Web accepts a JSON body at `POST /photo-search?page=1` with an optional category in the query string. It checks the session, origin, 4 KiB body limit and shared photo upload slots. Only the private Search service receives the submitted link. Suggestions, navigation URLs and results omit it. The tab retains it for retries and loses it on reload, just as it loses a local photo.
- Product link search is off by default. To enable it, set `SEARCH_SEMANTIC_ENABLED=true` and `SEARCH_PAGE_ENABLED=true` in both Search and Web. Set `SEARCH_API_URL` in Web. In Search, list the exact approved hostnames for pages in `SEARCH_PAGE_HOSTS` and for images in `SEARCH_PAGE_IMAGE_HOSTS`. The [internal API](../../../apps/search/quality/page-search.md#request-and-response) accepts an HTTPS link of up to 2,048 UTF-8 bytes. Its deadline is 45 seconds and Web allows 50 seconds.
- Every five minutes `repairAssets` checks the whole corpus for due, live assets. Admission records the first repair deadline in the database transaction, even if the workflow never starts. Repair respects terminal failures and the [dispatch budget](EMBEDDINGS_SERVICE.md#failures). It also checks for missing current embeddings of maintained profiles.

### HTTP API

Internal network only: no authentication, no CORS origins and no per-address rate limit, because every request comes from the web app. Set `SEARCH_CURSOR_SECRET` (at least 32 characters, shared by all instances) and `DATABASE_URL`; `SEARCH_PORT` defaults to 8084. Changing the secret invalidates the cursors in use.

`POST /search/products` takes a JSON body. Unknown fields are rejected.

| Field | Type | Notes |
|---|---|---|
| `q` | string | 1 to 200 characters after trimming; required without `cursor` |
| `categories` | string[] | up to 20, any of them |
| `minPrice`, `maxPrice` | number | inclusive, 0 or more |
| `limit` | integer | 1 to 48, default 12; with `suggest` 1 to 5, default 5 |
| `suggest` | boolean | search as you type: no session, so `cursor` is always null |
| `cursor` | string | the next page, optionally with `limit` |
| `reorder` | string | with a cursor, restart the same result set at the lowest (`asc`) or highest (`desc`) price |

The answer is `200` with `products` (`ProductDto[]`), `scores` (same order), `cursor` (null on the last page), `totalEstimate`, `totalIsCapped`, `mode`, `degraded`, `partial`, `removedSinceSearch` and `timings { embedMs, queryMs }`. A page can hold fewer products than `limit`, even none, and still have a next one: only `cursor` says where the list ends. `mode` is `lexical`, `hybrid` or `vector`, and `degraded` is true on every page of a text or mixed search that ran without its query vector.

| Status | `code` | Meaning |
|---|---|---|
| 400 | none | a field is invalid (`message` is a list) |
| 400 | `INVALID_SEARCH` | the fields don't work together |
| 400 | `INVALID_CURSOR` | not a cursor of this service |
| 410 | `SEARCH_EXPIRED` | run the search again |
| 503 | `SEARCH_UNAVAILABLE` | the database failed or took more than five seconds |

#### Semantic search

`SEARCH_SEMANTIC_ENABLED=true` turns on everything in this section. It is `false` by default: every search is lexical, no query reaches the embedding services and the two endpoints below answer a plain `404` without `code`. Only the staging stack sets it, for evaluation, because the activation gates (loaded latency on the deploy target, the retrieval gate) are open. It needs `EMBED_TEXT_URL` and `EMBED_IMAGE_URL`, and the process stops without them. Turning it off also ends the lists it ranked: their next page is a `410`.

- Text: `POST /search/products` is the same request. Search asks `embed-text` for the query vector, waits at most one second and answers `mode: "hybrid"`. Without a vector the answer is `mode: "lexical"`, `degraded: true`. `suggest` never asks for one.
- Image: `POST /search/products/image`, `multipart/form-data` with one `image` file and an optional `options` text field, the JSON of `{ categories, minPrice, maxPrice, limit }` with the limits of the table above. The image is a still JPEG, PNG or WebP of at most 10 MiB and 40 million pixels, checked by its content. `mode` is `vector`.
- Image with words: the same form with `q` in `options`, for example `{"q":"blue","categories":["Home"]}`. The same text limits apply. The service sends one request to `/embed/image` with `image` and `text`, then fuses the mixed vector ranking with the lexical ranking (`mode: "hybrid"`). An unavailable embedding leaves a lexical ranking with `degraded: true`. Invalid files still return image errors. A cursor reuses the original ranking without sending either input again.
- Similar products: `POST /search/products/:id/similar` with filters and limit as an optional JSON body. It does not take `q`. It ranks by the stored image and text vectors of the product, without inference, and leaves the product out ([Similar products](#similar-products)). `mode` is `vector`.

All return the response of a text search. Its `cursor` goes to `POST /search/products`, which also answers their later pages.

| Status | `code` | Meaning |
|---|---|---|
| 400 | `INVALID_SEARCH` | no image, or the fields don't work together |
| 404 | `PRODUCT_NOT_FOUND` | no product has this ID |
| 409 | `PRODUCT_NOT_INDEXED` | the product has no image, or its image or text isn't embedded yet |
| 413 | `IMAGE_TOO_LARGE` | too many bytes or pixels |
| 415 | `UNSUPPORTED_IMAGE` | another format, or an animated one |
| 422 | `INVALID_IMAGE` | the image can't be read |
| 503 | `SEARCH_UNAVAILABLE` | also when `embed-image` is away, busy or runs another profile |

A vector is only compared with embeddings of its own profile. Search finds that profile as [the indexer does](SEARCH_WORKFLOWS.md#embedding-profile) and rejects a query vector of another one, which degrades a text or mixed search and answers `503` for an image alone. An ambiguous profile does the same, and `503` for similar products.

Text and mixed searches use a cosine similarity floor of 0.40 for vector candidates, applied before the limit and never to the fused score. With this model that excludes nothing: the lowest similarity between two of the 117 catalog images is 0.53 (median 0.70), and nonsense queries score about 0.6 against every image. So a semantic text search can return every eligible product, in order, and `totalEstimate` is not a number of matches. The [labelled queries](#search-quality) don't give a useful text threshold either: on the `dev` part, the cutoff that empties all 16 no-match queries (0.66) also drops 57 of the 139 relevant products. A [photo or product link](#photo-matches-and-suggestions) uses a separate floor. Lists without words return at most eight products.

### Similar products

`similarity` is the mean of two cosines: image with image, and text with text (`name. category. description`, its first 500 characters). Products need 0.76, and the best 8 are returned, or none.

The image alone isn't enough. The catalog has isolated renders without a scene, so any two products are alike (0.71 on average): a golf ball scored 0.813 with a glass marble and 0.809 with a teacup. Measured on 24 products of the 12 categories, whose similar products were written down from the names before any ranking was seen:

| Ranking | nDCG@8 | First result is similar |
| --- | ---: | ---: |
| Image | 0.631 | 67% |
| Image, plus 0.05 in the same category | 0.720 | 71% |
| Image and the name against images, RRF | 0.671 | 71% |
| Image and text, RRF | 0.793 | 79% |
| Text | 0.799 | 79% |
| **Mean of image and text** | **0.857** | **92%** |

The table has no floor. With it nDCG@8 is 0.785, because it also drops some similar products, the first result stays at 92%, and lists have 5.1 products on average. The floor comes from the same 24 products, where 0.75 to 0.77 score about the same, so it is a starting point and not a calibrated threshold. With it, 12 of the 117 products have no similar ones. `apps/search/quality/similar.json` has the labels. To measure a running service:

```bash
node apps/search/quality/measure-similar.mjs <service url>
```

`product_text_embedding` holds the text vectors, with the md5 of the text they came from. The `search-embed-texts` schedule runs `embedProductTexts` every minute while the worker is up, which embeds the products without a current vector through `embed-text`, one at a time. A text that fails waits for the next minute without holding back the others. It does nothing while `SEARCH_SEMANTIC_ENABLED` is off. Until a changed text is embedded again, its previous vector is used.

After the first deploy, wait until every product has a row before judging the lists: until then a product without one answers `409`, and is missing from the lists of the others. `/health` doesn't show this. Before going back to a version without the schedule, pause `search-embed-texts` and wait for its running workflow, because an older worker can't run it, and resume it when the new version comes back. The table can stay.

While the catalog is being indexed, vectors only find the products already embedded; a text search still finds the others by their words. Image queries go before indexing, one inference at a time, but wait for the one that is running. `embed-image` answers nothing during an inference, so its 20 seconds start up to one inference late, and search waits 30 seconds for its answer. Allow a little more in the client. Each request opens its own connection, because the service closes idle ones when an inference ends, also with a request waiting.

Measured with the staging limits (`embed-text` 1 CPU, `embed-image` 2 CPUs, all services on the same 4 cores of a laptop) while indexing: text searches took 91 ms p50 and 111 ms p95 over HTTP (670 requests, none degraded). Image searches took 7.3 to 15.1 seconds one at a time (17 of 17 answered, a 4.8 MB photo included). Of four at once, two were answered and two got `503` after 29 seconds. Without indexing an image takes 7.5 seconds.

When the client closes the connection, the service skips the remaining queries and the session. A statement already running ends on its own or at its timeout.

`GET /health` answers `200` when the database does and `503` otherwise. `indexing.status` is `not_configured`, `retrying`, `running`, `stopped` or `failed`, with a `reason` for the first two (and `schedules_unavailable` while running), and never changes the status code.

## Flows

1. Search for products with words, an uploaded photo, words with a photo or a link to an approved product page. Price and category filters apply to products.
2. The [page reader](../../../apps/search/quality/product-pages.md#read-one-page) checks each redirect and the selected image. It accepts up to 2 MiB of HTML and 10 MiB of image data. It checks structured product data, social metadata and declared image dimensions in order. When dimensions are missing it accepts a single image or a unique match to the page heading. A blocked page counts as a failure.
3. Ingest one asset (workflow): stage -> validate/hash -> colors/size -> publish object -> embed (`embed-image`) -> status embedded.
4. Delete asset (workflow), as described under Identity.
5. Batch index (workflow), as described under payload boundaries. HNSW index built after the first bulk load of a profile.

## Lessons from Gallery's Instant Media Search

Google AI Edge Gallery ships the same model (EmbeddingGemma 2) for on-device photo search (`customtasks/smartalbum`, `services/semanticretrieval`, reviewed 2026-11-14). What it confirms and what we take:

- Confirms: image-only documents (name and location are stored next to the vector, never embedded), normalized 768-d vectors, incremental indexing by comparing source ids with indexed ids, inference paused for interactive work (it pauses while the user scrolls; we use the priority permit).
- Image token budget: it embeds photos with 70 vision tokens (input limit 256), video windows also with 70; the model's defaults are 280 for images and 140 for video. Our pinned transformers.js reads `max_soft_tokens` in `Gemma4ImageProcessor`, resizes each image to fit `tokens x 9` patches of 16 px (about 800x800 px at 280, 400x400 px at 70), and expands the image placeholder from each image's actual token count, so the budget is a processor setting. Gallery keeps a separate compiled-model cache per budget; for us the budget is part of the embedding profile (`imageTokenBudget`), so two budgets never share a profile. Spike 3.1b kept 280: 70 is 4.9x faster but loses about 0.035 nDCG@10 on image-to-image queries (text queries within noise).
- Find similar: Gallery re-embeds the photo. For an indexed asset we query with its stored `asset_embedding` (no inference, no permit); only uploaded or scraped images use the image lane. Goes into the step 5 design.
- Search as you type (step 6): 300 ms debounce, abort the previous request (the query lane honours the abort signal), keep the previous results on screen dimmed until the new ones arrive, grey out results below `max(0.40, top - 0.20)` as a display hint, computed on the result's cosine (a lexical-only result has none and is not greyed out), never on the RRF score, which stays below ~0.033 (the API's `min_similarity` stays the filter).
- A search result must still have a current product link at read time. Measure index completeness offline for the intended catalog and profile.
- Not taken: one fused vector per multi-image record (we keep one vector per image and score a product by its best image, so a query can match one view and links never force a re-embed); brute-force SQLite search (we are at ~100k assets); retry-on-next-run failures (we keep the repair workflow).

## Steps (each one reviewed before the next)
1. Infra (done): `docker/postgres/Dockerfile` (PostGIS 17-3.6 + `postgresql-17-pgvector=0.8.7-1.pgdg13+2`), compose `db` built from it on the existing volume, `storage` (RustFS) + `storage-setup`, migration `20261113000000_search_extensions` (pg_trgm, vector) with `extensions = [postgis, pg_trgm, vector]`, CI `database` job builds and runs the same image, `pg_isready -h 127.0.0.1` healthchecks (the socket check passed against the init-time server), S3 env vars in `.env.example`, integration tests for the extensions (halfvec, HNSW, iterative scan, trigram).
   Service topology moves to the steps that create each app, so compose never references a missing app: `embed-text` and `embed-image` (NestJS, root Dockerfile, `/health` ready after the model loads, `MODEL_CACHE_DIR` volume, read-only, memory limits 1.5 GB / 2.5 GB, ports 8085 / 8086) in step 3; `search` (NestJS, root Dockerfile, port 8084, `/health`, `pnpm dev:search`, its node_modules volumes and builder build filter) in step 4. `embed-image` depends on `db`, `storage-setup` (completed), `temporal`, and on `builder` with `condition: service_completed_successfully`; `search` only on `builder`, because its indexing waits for the others by itself; `embed-text` only on `model-fetch`, `db` and `builder` ([EMBEDDINGS_SERVICE.md](EMBEDDINGS_SERVICE.md), Compose): `builder` stays the single migration owner, so they never start against an old schema. Product, order and auth keep starting without them. Web `SEARCH_API_URL` (server only), the public search URL in `env.server.ts` / `app.config.server.ts`, and `S3_PUBLIC_URL` in the CSP `img-src` land in step 6 with the UI.
2. Schema and repository: all tables in the authoritative schema; asset search (HNSW + outer re-ordering) and product search (exact); integration tests: object keys (per generation, never reused, orphan detection), asset row-lock interleavings, filtered recall vs exact on fixtures, product search at realistic link ratios.
3. Embeddings (TypeScript, `@huggingface/transformers` pinned, model at a pinned HF revision, q4): spike done ([EMBEDDINGS_RUNTIME.md](EMBEDDINGS_RUNTIME.md)); `embed-text` and `embed-image` apps with the priority permit and activity-only workers; parity fixtures and loaded-latency gate; contract tests against `SearchRepositoryService`.
3b. Lexical relevance (before step 4, repository only): forward migration (`unaccent`, the `simple` + `unaccent` configuration, `product.search_document` maintained by extending the existing `search_text` trigger, backfill, GIN; the trigram index stays; the column declared in Prisma so product create/update keep working; checked on a fresh install and on an upgrade with data, followed by product edits); the lexical branch with its trigram fallback and RRF as specified under Search queries, with the exact oracle; `statement_timeout` on every search path and a per-process pool limit with a finite acquisition wait; benchmark with realistic names and descriptions at ~117, 5k and 20k products (100k assets), 200 candidates per branch, selective filters, common terms, typos and no-match queries, at a stated query rate and duration with timeouts and errors reported, while repository-level ingestion writes run (repeated end to end after step 5).
4. Workflows: ingest, delete, batch index, reconcile; Temporal tests + the batch-of-500 test with interactive work arriving mid-batch.
5. Product search API with mixed queries and approved product page links.
6. Marketplace search field, photo upload, approved product links and a shared results grid.
7. Corpus top-up to ~100k and KPI runs.

CI: everything is in the pnpm workspace, so the existing `verify` job lints, builds and unit-tests the embedding apps. Model weights are never downloaded in CI: inference is behind an `Embedder` interface with a deterministic fake. The `database` job (Postgres + RustFS) runs the activities against the real store with the fake embedder, and the batch-of-500 test uses the Temporal test environment. Tests with real weights (parity fixtures, loaded latency) are tagged and run manually and before activating a profile.

## Acceptance (dev hardware: Apple Silicon laptop, CPU only, 1 query at a time, ingestion optionally running)
- KPI 1, speed: asset search over the whole ~100k corpus, top-10 query step p95 < 50 ms with the active profile; product search measured separately at its real linked size; end-to-end text search p95 < 300 ms (embedding included); reported with and without ingestion running.
- KPI 2, accuracy: filtered recall@10 vs exact >= 0.95; nDCG@10 on the labelled set (~50 text, ~30 image queries) reported for the 768-d profile; the same harness is reused by the later profile-lifecycle change to compare truncated dimensions offline.
- Retrieval gate for the q4 profile (criteria fixed 2026-11-16, before the run): a fixed sample of 500 catalog images (manifest of ids and sha256, committed with the run) embedded with q4 and with the fp32 reference lock. Image to image: each sample image queries the other 499 (itself excluded), top-10 by cosine; overlap = |q4 top-10 ∩ fp32 top-10| / 10; pass if the mean is >= 0.9 and the 10th percentile >= 0.7. Text: the labelled text queries against the same 500, same overlap and thresholds. Relevance: nDCG@10 of q4 within 0.02 of fp32 for text and for image queries (paired over the same labelled queries, 95% bootstrap interval reported). Failing any of them blocks activation of the profile.
- KPI 3, product page reader: >= 80% correct main image on a fixed list of ~30 public product pages.

## Still open
- Which open product-photo dataset fills the corpus to ~100k (pinned revision, license, metadata mapping). Steps 1-6 don't depend on it: the pipeline is source-agnostic and starts with the 3D datasets.

## Design decisions

The [search workflow design](SEARCH_WORKFLOWS.md) covers admission, orphan cleanup, queue ownership and thumbnail reconciliation. The existing Compose builder remains the sole migration owner.

See Thumbnails under the product search contract. Revalidation drops a scored result when the product URL differs from the recorded source URL.

## Progress

### 1. Infra

- [x] 1.1 `docker/postgres/Dockerfile`: PostGIS 17-3.6 + pgvector 0.8.7 (pinned apt version)
- [x] 1.2 Compose `db` builds the image and reuses the `postgres_data` volume
- [x] 1.3 Compose `storage` (RustFS 1.0.5) and `storage-setup` (AWS CLI): bucket, public `assets/`, lifecycle on `staging/` and `query/`; credentials required
- [x] 1.4 Migration `20261113000000_search_extensions` and `extensions = [postgis, pg_trgm, vector]`
- [x] 1.5 CI `database` job builds and runs the same image; TCP healthcheck
- [x] 1.6 S3 variables in `.env.example`
- [x] 1.7 Integration tests: extensions created by migrations; halfvec, HNSW, iterative scan, trigram
- [x] 1.8 Review of step 1

### 2. Schema and repository

- [x] 2.1 Tables from the authoritative schema (embedding_profile, asset, asset_embedding, product_asset, search_session, query_upload, search_state, product.search_text)
- [x] 2.2 Asset search (HNSW + outer re-ordering) and product search (exact)
- [x] 2.3 Integration tests: object keys and orphan detection, row-lock interleavings, filtered recall vs exact, product search at realistic link ratios
- [x] 2.4 Review of step 2 (Codex, 7 rounds; approved 2026-11-14)

### 3. Embeddings service

- [x] 3.1 Spike: text, image, mixed; latency under load; go (TypeScript, no Python): [EMBEDDINGS_RUNTIME.md](EMBEDDINGS_RUNTIME.md)
- [x] 3.1b Spike: image token budget (decided 280, results in [EMBEDDINGS_RUNTIME.md](EMBEDDINGS_RUNTIME.md)) 70 / 140 / 280 (`max_soft_tokens`), same pinned model and q4 session. Per budget: image embedding p50/p95 and throughput at 4 threads (alone and with the text lane measuring), RSS, and on a labelled set of catalog images with text queries (the KPI 2 harness seed, at least 30 queries, plus 15 image-to-image queries) nDCG@10 and recall@10 with exact search. Pick the smallest budget whose nDCG@10 is within 0.02 of 280 (otherwise 280). `TransformersEmbedder` takes the budget as an option, sets it on the image processor, and reports it in the profile (read back from the processor, not from `image_seq_length`). Results in EMBEDDINGS_RUNTIME.md.
- [x] 3.2 `embed-text` (text-only session, `POST /embed/text`) and `embed-image` (priority permit: image queries > interactive > bulk; two activity-only workers; reads outside the permit; dispatch accounting, success-over-failure precedence, deferred repair deadlines), `model-fetch`, compose services with `MODEL_CACHE_DIR` and memory limits; plan: [EMBEDDINGS_SERVICE.md](EMBEDDINGS_SERVICE.md)
- [x] 3.3 Parity fixtures (fp32 reference + q4 baseline, text-only = full session) and the local loaded-latency and memory check; results in [EMBEDDINGS_RUNTIME.md](EMBEDDINGS_RUNTIME.md). MRL check deferred (768-d only in v1). Still open before activation: loaded latency on the deploy target with a bulk batch (needs step 4), the interleaving test (4.3) and the retrieval gate (7.1)
- [x] 3.4 Contract tests of the activities against `SearchRepositoryService` (fake embedder) in the `database` job

### 3b. Lexical relevance

- [x] 3b.1 Forward migration: `unaccent`, `simple` + `unaccent` configuration, `product.search_document` (trigger, backfill, GIN), Prisma field; fresh install and upgrade tests
- [x] 3b.2 Lexical branch (full text, trigram fallback), RRF merge, score breakdown, exact oracle
- [x] 3b.3 Timeouts and pool limits on the search paths; benchmark at ~117 / 5k / 20k products with ingestion writes
- [ ] 3b.4 Review of step 3b

#### Local repository benchmark

Run `SEARCH_BENCH=1 POSTGRES_HOST=localhost pnpm --filter @projectx/db test:integration -t benchmark` with the local database configured. The suite recreates the dedicated `_search_test` database. Set `SEARCH_BENCH_REPORT` to an absolute file path to retain the output.

The local run started with 100,000 synthetic asset vectors. HNSW took 176 s to build. Top-10 asset retrieval over 30 queries measured 21.3 ms p50 and 27.1 ms p95. For product search we repeated the 117 catalog entries with distinct image links. Each row below covers 40 hybrid requests, one at a time, paced at up to four per second. The writer admitted, published, stored and embedded synthetic assets through the repository. All 240 requests completed without errors or timeouts.

Cells show p50 / p95 in milliseconds. Each case has ten samples, so the nearest-rank p95 is the slowest observation. The last column filters to Games & Toys.

| Products | Assets written | Seconds | Queries/s | Common `scan` | Typo `spnoge` | No lexical hit `zzqxvjk` | Filtered `ball` |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 117 | 0 | 10.1 | 3.97 | 11.1 / 31.0 | 14.6 / 24.3 | 16.1 / 23.8 | 11.3 / 19.2 |
| 117 | 34 | 10.3 | 3.87 | 13.4 / 105.0 | 13.6 / 22.8 | 14.1 / 20.5 | 11.5 / 20.2 |
| 5,000 | 0 | 10.0 | 3.98 | 48.0 / 51.4 | 53.8 / 56.2 | 85.9 / 91.8 | 18.0 / 24.8 |
| 5,000 | 36 | 10.2 | 3.90 | 46.4 / 150.6 | 44.7 / 54.5 | 80.2 / 88.1 | 13.0 / 23.7 |
| 20,000 | 0 | 10.0 | 3.99 | 112.6 / 121.6 | 99.7 / 110.8 | 214.0 / 242.8 | 14.9 / 17.8 |
| 20,000 | 36 | 10.1 | 3.95 | 104.5 / 186.0 | 94.1 / 105.9 | 210.5 / 231.0 | 14.7 / 17.3 |

The no-match query leaves the least room for inference and HTTP within the 300 ms target. Repeat the end-to-end measurement after step 5 on the deployment target. These timings exclude model inference and do not measure retrieval quality.

The table predates the word similarity of the trigram fallback. A run with it on 2026-12-25 without writes measured `spnoge` at 16.7 / 24.1, 55.0 / 61.2 and 117.3 / 129.7 ms for 117, 5,000 and 20,000 products, and `zzqxvjk` at 19.7 / 37.8, 121.7 / 133.3 and 363.2 / 381.2 ms (444.1 / 467.7 with writes). Such a query reads the whole trigram index, so revisit it before the catalog reaches that size.

### Search quality

`apps/search/quality/queries.json` holds 179 labelled queries for the 117 catalog products, written from `catalog.json` before any search ran against them. `relevant` is what the query asks for (gain 3) and `related` is a near substitute (gain 1). Recall counts only `relevant`. Use the `dev` part for decisions. The `heldout` part only checks them, so don't tune on it. One person's reading of the catalog made the labels, and with 6 to 20 queries per type one query moves a number by 0.05 to 0.17.

```sh
node apps/search/quality/measure.mjs [--split dev|heldout] [--runs 5] [--details] <service url...>
```

The script reports recall@10, nDCG@10, the share of no-match queries that return anything, and p50/p95 over HTTP, per query type. Pass one service with `SEARCH_SEMANTIC_ENABLED` and one without to compare hybrid with lexical search.

Measured on 2026-12-25 with `compose.mobile-staging.yml` on a laptop (Apple M2 Max, Docker with 12 CPUs and 8 GB, amd64 database image, the CPU limits of the file) with all 117 images embedded and indexing idle. These are not staging numbers. Each cell shows the trigram fallback on the whole document (`96bc86b`) → on the closest words (`eec3e99`).

Queries used for the decision:

| Queries | n | Lexical recall@10 | Lexical nDCG@10 | Hybrid recall@10 | Hybrid nDCG@10 | Lexical results per query |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Names | 20 | 1.000 | 0.941 | 1.000 | 0.985 | 1.6 |
| Word order | 12 | 1.000 | 0.942 | 1.000 | 0.984 | 1.0 |
| Typos | 20 | 1.000 | 0.955 → 0.991 | 1.000 | 0.919 → 1.000 | 58.0 → 2.3 |
| Plurals | 8 | 1.000 | 0.930 → 0.978 | 0.958 → 1.000 | 0.935 → 0.996 | 40.9 → 3.9 |
| Spanish | 16 | 0.219 → 0.250 | 0.191 → 0.217 | 0.656 → 0.969 | 0.394 → 0.766 | 67.3 → 14.3 |
| Descriptions | 18 | 0.153 | 0.091 → 0.110 | 0.458 → 0.764 | 0.278 → 0.559 | 93.0 → 14.4 |
| All of these | 94 | 0.705 → 0.710 | 0.653 → 0.673 | 0.834 → 0.949 | 0.731 → 0.870 | 45.5 → 6.5 |
| No match | 16 | - | - | - | - | 45.4 → 12.8 |

Held-out queries:

| Queries | n | Lexical recall@10 | Lexical nDCG@10 | Hybrid recall@10 | Hybrid nDCG@10 | Lexical results per query |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Names | 10 | 1.000 | 0.965 | 1.000 | 1.000 | 1.2 |
| Word order | 7 | 1.000 | 0.950 | 1.000 | 1.000 | 1.0 |
| Typos | 14 | 1.000 | 0.882 → 0.961 | 0.929 → 1.000 | 0.808 → 0.930 | 74.2 → 5.1 |
| Plurals | 6 | 0.833 | 0.824 → 0.804 | 0.833 | 0.833 | 49.3 → 1.2 |
| Spanish | 10 | 0.300 → 0.200 | 0.192 → 0.180 | 0.450 → 1.000 | 0.331 → 0.972 | 65.0 → 30.7 |
| Descriptions | 10 | 0.600 | 0.579 → 0.578 | 0.600 → 1.000 | 0.556 → 0.883 | 87.4 → 11.2 |
| All of these | 57 | 0.789 → 0.772 | 0.725 → 0.740 | 0.798 → 0.982 | 0.740 → 0.940 | 50.5 → 9.1 |
| No match | 12 | - | - | - | - | 65.9 → 15.8 |

- The old fallback scored the whole name and description, so short documents won, and it kept every product that shared one trigram. `spnoge` returned 65 products with the sponge fifth, and `hamer` returned 47. Lexical search now returns the sponge first of 10, and only the hammer. Hybrid search ranks both first as well.
- Most of the hybrid gain comes from not fusing weak guesses: `martillo` and `something to boil water` have no lexical match, and noise displaced their vector ranking.
- On the held-out queries, lexical search alone loses a little on Spanish (`gafas de protección` no longer finds the goggles) and on plurals (`mugs` no longer lists the teacup). Both fell below the cutoff. It doesn't understand Spanish or descriptions, before or after.
- No-match queries still return something: 94% of the `dev` ones and all held-out ones in lexical search, and all of them, with the whole catalog, in hybrid search. Calculated from the same scores, a floor of 0.25 in lexical search too would lower that to 31% on `dev`, but it loses recall on Spanish (0.219 to 0.188) and descriptions (0.153 to 0.014).
- `motors` finds none of the three motors in either mode, because "gear motors" in two descriptions is an exact match and there is no stemming.
- Latency didn't change: hybrid p50 82 ms and p95 98 ms, lexical 5 ms and 8 ms (`dev` queries with a match, 5 runs, one at a time).

#### Photo matches and suggestions

An upload without words and the main image from a product link take the same path. The database applies a cosine floor of **0.71** with the shopper's filters before taking eight items. A successful search with no eligible item returns an empty list and a null cursor. The storefront shows “No products found”. A failed comparison still returns 503. If the best result falls below **0.90**, the first page sets `suggestionsOnly`. The storefront labels the list and keeps the scores private. Higher scores indicate visual resemblance and cannot establish product identity.

I calibrated these values on the 117 seed products with the pinned q4 profile. [The negative set](../../../apps/search/quality/photo-negatives.json) labels 24 absent objects by the IDs and image hashes in [the retrieval sample](../../../apps/search/quality/retrieval-sample.tsv), plus four absent books by [product page](../../../apps/search/quality/product-pages.json) and cover hash. It includes food, material handling, safety equipment and furniture. Each split contains 12 objects and two book pages. The original book, item 1000, belongs to development. I split the unchanged [positive labels](../../../apps/search/quality/photos.json) by zero-based position, even for development and odd for holdout.

On development I compared floors from 0.40 through 0.99 in 0.01 increments. I minimized the count of absent queries returning anything while keeping all original top-one hits and at least 90% of baseline alternative hits. Ties favored more alternative hits, then a lower floor. The strong threshold is the first hundredth above the highest negative score on development. I froze both settings before evaluating the holdout.

| Measure | Development before | Development after | Holdout before | Holdout after |
| --- | ---: | ---: | ---: | ---: |
| Absent queries returning anything | 14/14 | 11/14 | 14/14 | 11/14 |
| Absent queries returning an unqualified list | 14/14 | 0/14 | 14/14 | 0/14 |
| Unrelated items returned | 112 | 86 | 112 | 77 |
| Original ranked first | 15/15 | 15/15 | 15/15 | 15/15 |
| Labelled alternative in the first eight after excluding the original | 13/15 | 12/15 | 13/15 | 13/15 |

The holdout still returned suggestions for **78.6%** of absent queries. The book cover that previously returned a baseball now gives an empty list. The measured rate is specific to these labels, images and catalog. Known queries reuse indexed images. Different angles, backgrounds and other catalogs require new labels. This evaluation uses exhaustive cosine ranking with half-precision inputs. PostgreSQL integration tests cover the live filtering and response paths separately. Text, mixed, similar-product ranking and the production rollout decision are unchanged.

Use Node 24 and the private q4 cache from [the retrieval comparison](#quantized-retrieval-against-the-reference). Set `MODEL_CACHE_DIR` to the verified serving model directory. The evaluation reads the two book pages per split through the link reader with only `books.toscrape.com` allowed. A changed source image fails the run. Run the holdout with the values fixed on development.

```sh
pnpm turbo run build --filter=@projectx/search
node apps/search/quality/measure-photo-matches.mjs dev "$cache"
node apps/search/quality/measure-photo-matches.mjs holdout "$cache" 0.71 0.90
```

#### Staging photo baseline

On 2026-12-27 I measured the internal Search HTTP API on the mobile QA VPS at `ce742d8` (same Search sources as develop `408f5cd`). The 117 seeded products each had a distinct indexed thumbnail. The model used the q4 profile and 768 dimensions. Requests ran one at a time from the search container. This excludes browser upload time, authentication and gateway latency. I left the normal schedules enabled and did not start a bulk batch.

| Sample | Count | nDCG@10 | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| Photo, including the original | 30 | 0.913 | 9,869 ms | 15,905 ms |
| Same responses, alternatives only | 30 | 0.620 | same requests | same requests |
| Hybrid text, dev queries with a match | 94 | 0.870 | 117 ms | 151 ms |

All 30 photo queries put the original first and returned eight items. Four had no labelled alternative in the other seven places (Kylix drinking cup, DC motor, USB-C connector module and Long nose pliers). The first photo took 29,492 ms, close to the 30 s embedding deadline. The sample includes it. The p95 is the 29th fastest request.

The first text warm-up (`Kettle`) fell back to lexical search and the quality script stopped. A separate diagnostic pass on all 110 dev queries returned 110 hybrid answers (p50 146 ms, p95 260 ms). The table reports the subsequent complete run of `measure.mjs` with one warm-up and one pass. Recall@10 was 0.949 for the 94 positive queries. All 16 negative queries returned results. I did not tune on this sample or run held-out queries.

I chose 30 catalog thumbnails and labelled related SKUs before running this sample. These are known items from a small catalog, including products from earlier similar-product experiments. The labels are one person's judgments, not a held-out set of customer photos. The query bytes must match the recorded SHA-256. The exact SKU earns 3, each labelled alternative earns 1, and everything else earns 0. nDCG@10 uses those linear gains and log2(rank + 1) discounts. The service returns at most eight products even when asked for ten. Missing ranks contribute zero. For the alternatives score I remove the original from both lists, close the gap and recompute nDCG without fetching replacements. This measures alternatives in the displayed results, not the full vector index.

Run from the repository root with Node 24. Replay the recorded results without a model or network:

```sh
node --test apps/search/quality/photo-score.test.mjs
node apps/search/quality/report-photos.mjs < apps/search/quality/staging-photos.jsonl
```

To repeat on a seeded test stack, save this single value from PostgreSQL as `assets.json` (use unaligned, tuples-only output). Supply the internal search origin and a bucket URL that serves the public assets. Neither URL needs credentials. The runner stops on a failed request or an incomplete ranking. The report rejects missing or reordered observations.

```sql
SELECT json_object_agg(p.sku, a.storage_key)
FROM product p JOIN product_asset pa ON pa.product_id = p.id
JOIN asset a ON a.id = pa.asset_id
WHERE pa.role = 'thumbnail' AND pa.source_image_url = p.image_url
  AND a.status = 'embedded' AND a.deleted_at IS NULL;
```

```sh
node apps/search/quality/measure-photos.mjs http://search:8084 http://storage:9000/projectx-assets assets.json > photos.jsonl
node apps/search/quality/report-photos.mjs < photos.jsonl
node apps/search/quality/measure.mjs --split dev --runs 1 http://search:8084
```

#### Staging latency during indexing

On 2026-12-28 I repeated the internal HTTP measurements on the same mobile QA VPS at `ce742d8`. PostgreSQL still had the same 117 linked thumbnails. Search and the text worker each had one CPU and the image worker had two. The previous baseline ran with normal schedules and no requested bulk work.

| Requests during indexing | Count | p50 | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Hybrid text | 94 | 134 ms | 170 ms | 176 ms |
| Photo | 30 | 16,734 ms | 18,287 ms | 19,065 ms |

All 124 responses were HTTP 200 and none reported degradation. Every photo put its original product first. The text p95 stayed below the 300 ms target. Photo p95 went from 15,905 to 18,287 ms, about 2.4 seconds more. This measures server time before any shopper upload or network overhead.

One client submitted the 30 labelled photos in order, one at a time. A second client ran the 94 positive dev queries in order, with a 100 ms pause between responses. Both started after the first new thumbnail was embedded. The streams overlapped only at the start. Measurements include response body parsing inside the Search container. They exclude a text warm-up and the public gateway, browser and authentication. The baseline used separate streams. This compares two observed workloads and cannot isolate the effect of indexing alone.

Two concurrent clients submitted bulk jobs from the first 40 NV- SKUs in catalog order. Each client reused one unlinked test asset within a single dedicated test source, waiting for `ingestAsset` to finish before the next change. There was no change to a product link. I checked for active bulk workflows before each request. Together they finished 33 ingestions. I deleted the two test assets through the workflow and verified zero active test assets and 117 live embedded assets at the end.

The [timing trace](../../../apps/search/quality/staging-indexing.json) lists completions in milliseconds from the start of the probe. Each request row contains its completion time, duration, in-flight workflows at completion and cumulative completed workflows. Rows follow the same input order as the earlier baseline. For each stream, sort the second column and take the value at one-based rank `ceil(count × p)`.

An earlier pilot stopped when an existing test image changed because my test expected the admission generation to survive publication of changed bytes. I checked the new generation, removed the two pilot assets through `deleteAsset` and restarted with a fresh source. Pilot observations are excluded.

#### Quantized retrieval against the reference

The [fixed manifest](../../../apps/search/quality/retrieval-sample.tsv) contains 500 distinct image digests. Its SHA-256 is `7408b2dd25d65d0ec7fde7cd6c3211063b632f4cc7638f20963fd797c5e4dbeb`. I kept all 117 seed products in catalog order and added 383 thumbnails from [NVIDIA SimReady Assets converted by codepawl](https://huggingface.co/datasets/codepawl/simready-glb/tree/0d89dfd87fb0ae28596f9d94cdb9bd60d44a7188) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). I excluded seed URLs, kept the CC-BY-4.0 rows with a simple WebP thumbnail name, sorted by SHA-256 of the UTF-8 asset name and took the first 383. The extra images are distractors in an offline comparison. They have no catalog products or relevance judgments. The original seed credits remain in [catalog.json](../../../packages/db/prisma/catalog/catalog.json).

Both runs use the locked model revision, 768 dimensions, 280 image tokens and the same query prompt. I use exact cosine ranking, breaking ties by manifest order. Each of 500 images searches the other 499. Photo relevance uses the 30 fixed labels with the source removed. Each related SKU earns 1. The 94 positive dev text queries search all 500 images, with gains of 3 for relevant and 1 for related products. Unjudged images have zero gain. I also report overlap on all 110 dev queries, including the 16 with no labelled match, as a separate diagnostic. It does not change the predeclared positive-only comparison. No held-out queries enter this comparison. These scores measure the model alone. The storefront uses product filtering, hybrid ranking for text and an eight-item photo cap.

On 2026-12-28 I ran both profiles locally on CPU using the same pinned image bytes. I split each profile into two independent processes with two inference threads each. Each processed alternating manifest rows. I checked both sets of 610 vectors against the expected profiles and digests. The single-process commands below also load the completed cache. A separate implementation ranked by squared Euclidean distance on unit vectors and reproduced the overlap and nDCG values. The [full result](../../../apps/search/quality/retrieval-results.json) includes hashes of the model locks, labels and manifest.

| Input | Queries for overlap | Mean overlap | p10 | Labelled | q4 nDCG@10 | fp32 nDCG@10 | Difference | Paired 95% interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Image | 500 | 0.8060 | 0.70 | 30 | 0.4861 | 0.4602 | +0.0259 | −0.0342 to +0.0924 |
| Text | 94 | 0.7479 | 0.60 | 94 | 0.5657 | 0.5868 | −0.0211 | −0.0512 to +0.0092 |

Both mean overlaps missed the target. Image p10 met the threshold and text p10 missed it. The image score was higher with q4 and text was lower. Both absolute differences exceed 0.02. Both intervals include zero, so these data do not establish a direction of change in relevance. Including all 110 dev text queries gives 0.7327 mean overlap and 0.50 p10.

For each modality, the overlap gates are a mean of at least 0.90 and a nearest-rank 10th percentile of at least 0.70. The absolute difference in mean nDCG@10 must be at most 0.02. Intervals use 10,000 paired bootstrap resamples of per-query q4 minus fp32 scores with seed 20261116. The report exits with status 1 if either modality fails a gate. The sample is small and its added images are unjudged, so this cannot estimate relevance on other catalogs.

Run from the repository root with Node 24. Set `MODEL_CACHE_DIR` to a private model directory. Fetch each lock once if absent. The image URLs are public and pinned. Keep the cache outside the checkout. The recorded comparison intentionally returns status 1. A missing file or invalid profile instead throws an error before producing a report. Repeating the same command resumes verified image vectors. The report needs no network or model.

```sh
pnpm turbo run build --filter=@projectx/embeddings
MODEL_LOCK=serving pnpm --filter @projectx/embeddings models:fetch
MODEL_LOCK=reference pnpm --filter @projectx/embeddings models:fetch
cache=$(mktemp -d)
node apps/search/quality/measure-retrieval.mjs q4 "$cache"
node apps/search/quality/measure-retrieval.mjs fp32 "$cache"
node apps/search/quality/measure-retrieval.mjs report "$cache"
```

**Production decision for #125**

Keep semantic search disabled in production. The q4 profile failed the fixed retrieval criteria. Preserve the current thresholds and use the same manifest for any future candidate. The fp32 graph is a reference only. The photo latency and the no-match example in [#142](https://github.com/proyecto26/projectx/issues/142) are additional reasons to test with real shopper images before release.

### 4. Workflows

- [x] 4.1 [Specify admission, cleanup, queues and reconciliation](SEARCH_WORKFLOWS.md) before implementation
- [x] 4.2 Ingest, delete, batch index, reconcile, orphan sweep, their schedules; compose `search` service depending on `builder`; staging stack ([MOBILE.md](../../../deployment/staging/MOBILE.md))
- [x] 4.3 Temporal tests and the batch-of-500 test across the search and embedding workers, replay of recorded histories

- [ ] 4.4a Refresh images whose bytes change behind the same URL
- [x] 4.4b Serve the stored thumbnail of each scored image

### 5. Search API

- [x] 5.1 Define how the API returns the scored thumbnail and revalidates its link before implementation
- [x] 5.2a `POST /search/products` for text queries: lexical ranking, price range, sessions, suggestions
- [x] 5.2b Query vectors, image queries and similar products behind `SEARCH_SEMANTIC_ENABLED`; activation waits for 7.1 and the loaded latency on the deploy target
- [x] 5.2c Text with an image through the image endpoint and the marketplace
- [x] 5.2d The signed-in photo gateway forwards product links to `POST /search/products/page`. Search ranks products using the main image from the page.

### 6. UI

- [x] 6.0 Marketplace results, load more and header suggestions use text search, with `SEARCH_API_URL` and the `/product` fallback
- [x] 6.1a Search by photo from the header and similar products from the product page, behind the same flag
- [x] 6.1b When link search is enabled, signed-in shoppers can paste a product link from an approved host into the header search field.
- [x] 6.2 Allow the configured `S3_PUBLIC_URL` origin in the web image policy. The browser uses the web routes and the search API stays private.

### 7. KPIs

- [x] 7.1 Measure [catalog quality](#staging-photo-baseline), [latency during indexing](#staging-latency-during-indexing) and [q4 against fp32](#quantized-retrieval-against-the-reference). The measurements are complete. Production activation is blocked.
