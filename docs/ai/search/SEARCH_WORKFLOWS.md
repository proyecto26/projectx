# Search workflow design

Step 4.1 of [visual search](VISUAL_SEARCH.md). This is the contract for the search worker. The database already enforces asset generations and dispatch accounting. The database package exposes the reconciliation cursor and retry records through `ThumbnailReconciliationService`. The reconciliation workflow and its Nest activities live in `apps/search`. The worker runs in the same process as the [search API](VISUAL_SEARCH.md#http-api).

## Run the search service

Build with `pnpm turbo run build --filter=@projectx/search...` and run `pnpm --filter @projectx/search start:prod` (`pnpm dev:search` while developing). Text search needs `DATABASE_URL` and `SEARCH_CURSOR_SECRET`. [Semantic search](VISUAL_SEARCH.md#semantic-search) is off by default and also needs `EMBED_TEXT_URL` and `EMBED_IMAGE_URL`.

Indexing also needs `TEMPORAL_HOST`, `S3_BUCKET`, `S3_REGION`, `EMBED_IMAGE_URL` and `SEARCH_ORIGIN_HOSTS`; without them it stays off and `/health` names the first one missing. It retries with a delay of up to a minute until everything it needs is there, and `/health` says what it waits for. Set `TEMPORAL_NAMESPACE` if it differs from `default`, and [`TEMPORAL_TLS` or `TEMPORAL_API_KEY`](../../backend/README.md#connect-to-temporal-cloud) for a server with TLS. Match the embedding workers' `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` and credentials (`S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` together or the default credential chain). `SEARCH_ORIGIN_HOSTS` takes comma-separated HTTPS hostnames or `*.example.com` wildcards. Images from other hosts are denied and end as terminal failures, so an empty list keeps indexing off.

If the worker fails while running, the process drains and exits with code 1 for the restart policy. On SIGTERM, activities get 30 seconds to finish, and the shutdown waits at most 40 for the worker before it drains HTTP, so give the container a stop period of a minute. The worker runs at most five activities at once, because they share the database pool with HTTP.

### Embedding profile

The embedding services register their profile at startup, so a new environment can't know its ID. Search uses the registered profile while there is only one. With several it waits (`profile_ambiguous`) until `SEARCH_PROFILE_ID` names one, because a change of profile embeds the whole catalog again.

A registered row doesn't prove which profile the workers run. Search asks `embed-image` (`GET /health` at `EMBED_IMAGE_URL`, with 25 seconds to answer, because an inference blocks the reply) before its worker starts, and again at the start of every reconciliation run and repair page. While that service is away or runs another profile, scans fail without admitting or claiming anything, and the next tick tries again. Work dispatched around a profile change can still fail as `profile_mismatch`. It stays due for repair, which retries it after 15 minutes under the profile search then uses.

### Schedules

Search creates its schedules when the worker starts and checks them every minute. Times are UTC. Overlapping ticks are skipped.

| Schedule | When | Starts |
|---|---|---|
| `search-repair-assets` | Every 5 minutes | `repairAssets` |
| `search-reconcile-products` | Every minute | `requestReconciliation({ full: false })` |
| `search-embed-texts` | Every minute | `embedProductTexts()`, see [similar products](VISUAL_SEARCH.md#similar-products) |
| `search-reconcile-all` | 03:15 | `requestReconciliation({ full: true })` |
| `search-sweep-orphans` | 04:15 | `sweepOrphans` |

A start updates existing schedules to the current version and profile and keeps a pause made in Temporal. To stop periodic work, pause the schedule: a deleted one comes back within a minute. For a full scan now, run `temporal schedule trigger --schedule-id search-reconcile-all`.

### Losing Temporal

PostgreSQL is the source of truth and Temporal's state can be discarded, as in staging. The search worker notices its missing schedules within a minute. Before it creates them, it makes the assets held by queued work due (`releaseDispatches`), because a bulk dispatch defers repair for eight hours. Deadlines of up to 32 minutes stay, so failures keep their backoff. The next repair scan resumes the work, which costs each of those assets one of its five attempts. Embedded assets stay as they are. The same happens if someone deletes a schedule. Active ingestions keep their workflow ID, so repair skips them. A `runEmbeddingBatch` started on its own has another ID, and nothing starts one yet: before a feature does, protect its items here, because repair could spend their last attempt while the batch is queued.

The search and `embed-image` processes exit when a Temporal worker dies. Give both a restart policy without a limit.

## Admit once per source revision

An activity calls `admitAsset` with a nonempty, stable admission key. Use a source revision or a content digest when available. For a catalog thumbnail, use the exact image URL as the external identity and a digest of that identity as the key when no revision exists. A product edit unrelated to the image must reuse the key. A mutable URL alone cannot reveal changed bytes. An explicit refresh must fetch and compare the bytes through the fenced publication path. That refresh is deferred. The MVP catalog pins its images to dataset revisions. Search can display the indexed copy when web has a public bucket URL.

- Serialize admissions on the source and external ID. A retry uses the same key and generation. Check that an upstream revision is still current before replaying an old admission. The repository only compares the current key, so serialize source updates and reject superseded revisions before calling it.
- Skip suppressed and terminal outcomes. For a reused generation, leave completed work and future retry deadlines alone. The caller can still attach a current thumbnail to another product.
- After a new admission commits, call `signalWithStart` on `ingest-<assetId>` with the generation. The database sets `next_attempt_at` to 15 minutes after admission in the same transaction. A crash before signalling is recoverable by the five-minute repair scan.
- The signal handler keeps the greatest requested generation. At each activity boundary, carry any newer generation into continue-as-new after handlers finish. Carry forward the generation returned by publication if replacement advanced it. Recheck the database fence before doing work, including after a late signal starts a new run. A deletion or superseded generation ends obsolete work.

## Ingest one generation

The `ingestAsset` workflow receives a fence and the `requestGeneration` signal from reconciliation. It checks dispatch eligibility before publication and again before embedding. Reconciliation passes `lane: "bulk"`, which a newer generation keeps: the first scan admits the whole catalog, and the five-minute timeout of the interactive queue is too short for that. Without a lane, embedding is interactive. Signals coalesce to the greatest generation. A newer request starts a fresh run at the next activity boundary. A generation advanced by publication uses the same dispatch ID for embedding.

The search worker must supply `stageAndHash(fence, dispatchId)`. This activity has a 15-minute schedule-to-close limit across three attempts. Return `{ kind: "stored", generation, profileId }` after storage commits, `{ kind: "skipped" }` for obsolete work or `{ kind: "failed" }` after recording an item failure. Keep URLs, keys and image bytes out of workflow history.

## Embed stored images

Start `runEmbeddingBatch` on the search queue with `{ items, profileId, lane }` for a new dispatch of stored assets. Pass 1 to 500 distinct asset IDs with their generations. The default lane is `bulk`. The `interactive` lane accepts a single asset. This workflow starts its own dispatch. Ingestion or repair that already counted a dispatch must keep its ID across stages.

Before each call to `embedAssets`, the workflow calls `beginEmbedding` on the search queue to refresh the repair deadline. It schedules only the included items. Infrastructure failures allow up to five schedules with the same dispatch ID and delays of 1, 2, 4 and 8 seconds. This covers a full day of six-hour bulk queue timeouts. A profile mismatch stops immediately and is left to repair. On exhaustion, `exhaustEmbedding` only affects work still owned by the dispatch. Cancellation leaves the deadline for repair.

After the activity completes, `embeddingOutcomes` reads the original page in input order, including items finished by a previous attempt. A recorded item failure goes to repair. The workflow returns database outcomes without vectors or object contents.

To exercise both embedding queues, generate the Prisma client, build the dependencies with `pnpm turbo run build --filter=@projectx/embeddings-app^...` and run `pnpm --filter @projectx/embeddings-app test:integration -t 'batch workflow'`. The suite recreates a disposable database named after `DATABASE_URL` with the suffix `_embed_test`. It starts Temporal test workers with the production activities, in-memory objects and a fake embedder. The tests check interactive priority during a 500-item batch, activity payload sizes and dispatch accounting after a worker restart.

## Dispatch and storage

The search service owns the `search` queue, including reconcile, repair, batch orchestration and cleanup. Only `embedAssets` runs on the embedding queues. Use `embeddings-interactive` for a single interactive request and `embeddings-bulk` for batches. Pass up to 500 fences, the profile ID and the dispatch ID. Keep vectors and image bytes out of history.

Use the [embedding activity contract](EMBEDDINGS_SERVICE.md#activity-contract) for timeouts, heartbeats and attempt accounting. Call `beginAttempt` before each stage with the same dispatch ID until a processed failure needs another attempt. Preserve that ID across queue timeouts and worker shutdown. Count only included fences. A workflow giving up on an embedding calls `exhaustAttempts` for its own dispatch. A publication ended by an outage, a restart or its time limit keeps its deadline instead, and repair retries it until its five attempts run out. Terminal rows stay out of scheduled repair.

Before publication, call `inspectStagedImage(bytes)` from `@projectx/embeddings/ingestion` inside the activity. This entry point leaves inference in the embedding process. It checks JPEG, PNG and WebP signatures, rejects multiple pages reported by the decoder and enforces the 20 MiB and 40 million pixel limits. It decodes a preview and hashes the original bytes. Publish those same bytes with the detected media type.

The result includes the displayed dimensions and up to three color names. A 64 × 64 preview preserves the aspect ratio. Each pixel votes for its closest palette color in RGB space, weighted by opacity. A color needs at least 10% of the visible weight. The palette order resolves ties.

Use `S3StagingStore.stage` to write a private download. Call `inspect` on the selected staging key and reserve the returned `object` in PostgreSQL. The local `copyTo` function checks the destination digest and extension, then requests a server-side copy conditional on the inspected ETag. A changed source fails the copy. Inspect again before retrying. Call `discard` only for staging keys that can be released. Keep the copy function and bytes inside the activity.

Set a 15-minute schedule-to-close cap on each publication activity, including retries. Pass the inspected staging key to `publishObject(fence, object, stagingKey)` before copying. Call `markStored(currentFence, storageKey, stagingKey)` with the returned generation and the same staging key after copying. A new download can replace an expired staging key within a generation. If publication reports `content_changed`, reread the source and leave the new staging object alone. Omit the staging key only when there is no staging object. Keep storage I/O outside transactions. A timeout cannot guarantee that a remote copy stopped.

Call `expireStaging(fence, stagingKey, dispatchId)` only when storage confirms that the selected private object is missing. A URL-backed asset can download again in the same dispatch. An upload with no origin becomes terminal with `staging_expired`. Reread the source after a lost response or a key change. A timeout or temporary storage failure keeps the key.

The daily `sweepOrphans` workflow pages through `assets/`, 500 objects at a time in key order. For objects older than one day by storage modification time, call `unreferencedObjects` after listing each page, and once more for each key right before deleting it. Delete only returned keys that have the published format. Skip deletion on database failure and accept already absent objects. A late copy after deletion has a new modification time and becomes eligible on a later sweep. Keys that lose their reference cannot be reused.

## Find and claim repairs

Every five minutes, start a new scan with `SearchRepositoryService.repairPage(profileId)` using the single maintained profile. Follow `next` as the exclusive asset ID until it is null. Each read returns at most 500 fences across all sources, including assets without product links. It finds due work and embedded assets missing a vector for the current generation. Each scan starts at the beginning to catch items that became due behind the cursor.

Run `repairAssets({ profileId })` on the search queue. Each page continues as new at the exclusive cursor. Groups of up to ten child workflows use the same `ingest-<assetId>` IDs as interactive work. An active ingestion keeps ownership. A failed child leaves other repairs running. The child calls `beginRepair` before publication and sends stored assets to `embeddings-bulk`. A newer generation signalled during repair resumes as interactive work.

Keep the page of fences for retries. Call `beginAttempt(items, dispatchId, deferSeconds, { profileId })` before scheduling repair. The transaction checks eligibility again after locking the assets. A fresh dispatch skips deferred items (`not_due`). Replaying the same dispatch can recover a lost response without spending another attempt. A missing vector returns the asset to `stored` with its existing budget. Schedule only `included` items and reuse the dispatch ID across stages. Ordinary ingestion omits the fourth argument.

## Reconcile product thumbnails

Use one active `reconcileProductAssets` run, with the workflow ID `reconcile-product-assets`, across the minute schedule, nightly scan and manual requests. Schedules add a timestamp to their workflow IDs, so each tick runs `requestReconciliation`, which starts the scan. If one is already running, a full tick signals `requestFullScan` and an incremental one ends. Coalesce overlapping requests and retain a pending full-scan request until served. A failed run is retried every minute, up to 60 times, with its input, so a full scan survives a short outage. A run that fails with a full request pending continues as a full scan, which then has the same retries. Database reads and writes happen in activities.

1. Read the committed watermark from `search_state`. Before the first page, capture the upper bound once as `(now() AT TIME ZONE 'UTC')::timestamp(3)` to match the UTC values Prisma writes to `product.updated_at` regardless of the database session's time zone. Scan `watermark - 5 minutes <= updated_at < upper` in ascending `(updated_at, id)` order. Page strictly after the last tuple. Preserve millisecond precision and both bounds across retries and continue-as-new. The five-minute overlap accommodates clock skew between the writer and database as well as late commits. The first run and nightly full scan omit the lower bound to catch older changes.
2. Compare the current URL with the thumbnail link. For a changed URL, admit the asset and attach its fence using `attachThumbnail`. The link can exist before embedding succeeds. Repair can then finish the asset independently. For a removed image use `detachThumbnail`. Both methods lock the product and recheck its URL. Attachment then locks affected assets in ascending ID order. Never hold these locks while calling storage or Temporal.
3. On transient failure, persist one pending entry per product in `search_state` under `thumbnail:<productId>` with its next retry time and attempt count. Persist only the product ID and retry metadata. Every run processes due entries independently of the time window and rereads the product. Back off from one minute to at most one hour. A changed URL or stale fence requires a fresh read. Clear the entry on convergence, product deletion, suppression or terminal failure. A new URL is a new identity and can proceed immediately. Count suppressed and terminal outcomes separately. Attachment retries never reset the embedding budget.
4. Advance the watermark to the captured upper bound only after every page has either converged or durably recorded its outstanding items. If persisting a retry fails, fail the run and keep the old watermark. Never advance on a partial scan or move the watermark backwards. Replaying a completed attachment is safe.

### Refreshing a live thumbnail

The nightly full reconciliation or a manual full scan also checks embedded product thumbnails that still have the same URL. The minute scan never does this. Each full page reads up to four products serially. The existing downloader enforces the origin allowlist, redirect checks, byte limit and timeout. Each check allows 45 seconds for fetching and staging and sends a heartbeat every ten seconds. Origins may serve different bytes without changing validators, so each full pass reads the body and compares SHA-256. Budget for that traffic before enabling indexing on a large catalog.

Equal bytes skip staging, publication and inference. For changed bytes, decode and validate them, then write a private staging object. The transaction locks the product before the asset, rechecks the link, URL and generation, reserves the next key and records the staging key in the same commit. At this point the old vector is removed. Signal the existing bulk ingestion workflow with only the new fence. The ingestion activity reads the staged bytes, completes publication and sends them for embedding. The normal repair deadline covers a lost notification. The URL admission key remains stable for other products sharing that URL.

A failed fetch or decode leaves the current embedding intact until the next full scan. Logs identify the product and operation without a URL. Discard only a known losing staging copy. On an ambiguous commit the staging lifecycle cleans up unused bytes. Existing progress counters include a successful refresh in `attached`. A full scan occupies the shared reconciliation workflow while it runs. A slow origin can delay the next minute scan.

### Repository contract

Call `openWindow` once and carry its ISO UTC bounds through the run. Read `page(window, after)` in order, starting with a null cursor. Each page contains at most 500 product IDs and timestamps. Read each current URL inside the activity with `current(productId)`. Call `finishPage(window, page, retryIds)` only after handling every item, including an empty final page. Pass the returned page cursor to the next read after the transaction commits.

The final transaction advances `reconcile:thumbnails` alongside the last retry changes. Earlier pages only record retries and clear resolved entries. Replaying the same failure in a window leaves its attempt count unchanged. An edit with a different `updated_at` bypasses the previous backoff and starts a fresh count on failure. The retry entry stores the revision timestamp, window, due time and count. Product URLs stay in the catalog.

### Temporal handoff

Start `reconcileProductAssets` with one shared workflow ID on the `search` queue. A `requestFullScan` signal sets a pending flag. The workflow finishes the current scan, then starts a full scan with fresh bounds using continue-as-new. Every 100 pages, or earlier if Temporal requests it, the workflow carries the current window, last committed cursor, progress counters and pending flag into a new run. The `reconciliationProgress` query reports the current scan's counters.

A newly admitted asset starts or signals `ingestAsset` on `search` with ID `ingest-<assetId>`, input `{ assetId, generation, lane: "bulk" }` and signal `requestGeneration(generation)`. Reused admissions only need a link. If the initial signal never reaches Temporal, the admission deadline lets repair recover it.

Run `pnpm turbo run test --filter=@projectx/search` after generating the Prisma client. The tests exercise Temporal histories with repository doubles. They inspect the ingestion start and signal without executing ingestion. Database tests cover the checkpoint transaction separately. `test/histories` holds recorded runs of earlier versions, which every change must replay: a deployment can find runs like these open.

## Delete one generation

Start `deleteAsset` on the search queue with the asset ID and generation observed by the caller. The workflow submits the same fence on every attempt. The activity calls the repository's deletion transaction and leaves object removal to the orphan sweep.

A committed deletion returns `deleted`. A retry after a lost response can return `already_deleted`, which also confirms the asset is suppressed. A `missing` asset or a `stale` generation ends the request without changing anything. Never fetch a newer generation to retry a deletion. A restored asset must survive a delayed request.

## Acceptance cases for steps 4.2 and 4.3

- Race identical admissions, replay signals out of order and crash between admission and signalling. Verify one generation, eventual repair and no resurrection after deletion.
- Lose the publication response, replace the source and complete the old copy late. Verify the current object survives and the old key ages out.
- Exercise a 500-item bulk batch with an interactive arrival, worker shutdown and queue timeout. Check dispatch counts, task queues and the 256 KiB result limit.
- Repeat a scan in UTC and a non-UTC session. Verify identical bounds for the same instant, inclusion of the lower boundary and deferral of a row at the upper boundary to the next scan.
- Page through identical timestamps and fail an attachment for longer than five minutes. Verify recovery without another product edit. Fail the retry write and verify the cursor stays put.

## Resume ingestion from the current generation

Read `ingestionSource(fence)` inside the activity. Keep the origin URL and bytes out of workflow history. For `download`, write the bytes to a fresh private `staging/<uuid>` key before calling `recordStaging(fence, key)`. Use the key returned by the transaction. If another download won, discard only the losing copy. After a lost response, read the source again before discarding any copy.

A `staged` result takes precedence over the origin. Keep that copy until `markStored` commits. A reserved object key alone cannot prove the copy completed. A `stored` result can proceed to embedding and an `embedded` result ends the run. Stop obsolete work on a deleted or superseded generation. Deletion and restore both clear the staging reference. Restore fetches the origin again.

### Publication inside the search activity

Call `publishAsset` from the activity after dispatch admission. Supply the repository, the staging store, a bounded origin downloader and the active profile ID. Only return the resulting publication status to the workflow. The helper rereads the source up to three times per attempt when a key expires or changes. It leaves ambiguous writes for a fresh read on retry. A cleanup failure after commit leaves a private object for the staging lifecycle.

Register `createStageAndHash({ repository, store, profileId, originHosts })` as `stageAndHash` on the search queue. It sends a heartbeat every ten seconds with a 45-second heartbeat timeout. The activity records rejected origins, oversized files and decoder failures as terminal item failures. Fetch and storage failures keep their staging copy and get a repair deadline. A retry in the same dispatch observes the recorded failure. A failed write to the repository still reaches Temporal as a sanitized infrastructure failure. Cancellation stops work without recording an item failure. Worker shutdown permits retry.

Run `pnpm --filter @projectx/embeddings-app test:integration` with `S3_TEST_ENDPOINT` pointing to the local object store and its test credentials in `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` to check publication and resumption against PostgreSQL. The tests use fixture bytes. The Temporal test starts from a staged image, uses the real publication activity and a fake embedder, checks the dispatch ID on both queues and replays history.

### Origin downloads

Use `createOriginDownloader` with an explicit list of trusted DNS hostnames. An empty list disables downloads. An entry is an exact hostname or a wildcard such as `*.example.com`, which covers subdomains at any depth but not `example.com` itself. Broader wildcards such as `*` or `*.com` stop the worker at startup. There is no public suffix list, so never configure a shared suffix such as `*.co.uk`. The catalog images need `huggingface.co,*.hf.co` because the CDN host varies by region.

The downloader accepts HTTPS on port 443, checks all IPv4 answers during socket lookup and connects using a checked address. It rejects literal addresses, credentials and compressed responses. IPv6-only origins are unsupported. It follows at most three redirects and repeats every check on each hop. It drops redirect bodies unread and forwards no cookies or credentials. A redirect to a disallowed target is `origin_denied`. A missing location or a fourth redirect is `fetch_failed`.

One 30-second deadline covers lookup, connection and streaming for the whole chain. The downloader limits the declared and actual body to 20 MiB. Staging inspection validates the bytes before publication. Download errors contain fixed codes so signed query parameters stay out of workflow history.
