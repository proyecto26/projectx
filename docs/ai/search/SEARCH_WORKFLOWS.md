# Search workflow design

Step 4.1 of [visual search](VISUAL_SEARCH.md). This is the contract for the upcoming worker. The database already enforces asset generations and dispatch accounting. The database package exposes the reconciliation cursor and retry records through `ThumbnailReconciliationService`. The reconciliation workflow and its Nest activities live in `apps/search`. Worker startup and schedule registration remain disabled until ingestion and repair are available.

## Admit once per source revision

An activity calls `admitAsset` with a nonempty, stable admission key. Use a source revision or a content digest when available. For a catalog thumbnail, use the exact image URL as the external identity and a digest of that identity as the key when no revision exists. A product edit unrelated to the image must reuse the key. A mutable URL alone cannot reveal changed bytes. An explicit refresh must fetch and compare the bytes through the fenced publication path.

- Serialize admissions on the source and external ID. A retry uses the same key and generation. Check that an upstream revision is still current before replaying an old admission. The repository only compares the current key, so serialize source updates and reject superseded revisions before calling it.
- Skip suppressed and terminal outcomes. For a reused generation, leave completed work and future retry deadlines alone. The caller can still attach a current thumbnail to another product.
- After a new admission commits, call `signalWithStart` on `ingest-<assetId>` with the generation. The database sets `next_attempt_at` to 15 minutes after admission in the same transaction. A crash before signalling is recoverable by the five-minute repair scan.
- The signal handler keeps the greatest requested generation. At each activity boundary, carry any newer generation into continue-as-new after handlers finish. Carry forward the generation returned by publication if replacement advanced it. Recheck the database fence before doing work, including after a late signal starts a new run. A deletion or superseded generation ends obsolete work.

## Dispatch and storage

The search service owns the `search` queue, including reconcile, repair, batch orchestration and cleanup. Only `embedAssets` runs on the embedding queues. Use `embeddings-interactive` for a single interactive request and `embeddings-bulk` for batches. Pass up to 500 fences, the profile ID and the dispatch ID. Keep vectors and image bytes out of history.

Use the [embedding activity contract](EMBEDDINGS_SERVICE.md#activity-contract) for timeouts, heartbeats and attempt accounting. Call `beginAttempt` before each stage with the same dispatch ID until a processed failure needs another attempt. Preserve that ID across queue timeouts and worker shutdown. Count only included fences. A workflow giving up calls `exhaustAttempts` for its own dispatch. Terminal rows stay out of scheduled repair.

Set a 15-minute schedule-to-close cap on each publication activity, including retries. Reserve the immutable object key in PostgreSQL before copying, then call `markStored` with the returned generation and key. Keep storage I/O outside transactions. A timeout cannot guarantee that a remote copy stopped.

Call `expireStaging(fence, stagingKey, dispatchId)` only when storage confirms that the selected private object is missing. A URL-backed asset can download again in the same dispatch. An upload with no origin becomes terminal with `staging_expired`. Reread the source after a lost response or a key change. A timeout or temporary storage failure keeps the key.

The sweep pages through `assets/`. For objects older than one day by storage modification time, call `unreferencedObjects` after listing each page. Delete only returned keys. Skip deletion on database failure and accept already absent objects. A late copy after deletion has a new modification time and becomes eligible on a later sweep. Keys that lose their reference cannot be reused.

## Reconcile product thumbnails

Use one active `reconcileProductAssets` run across the minute schedule, nightly scan and manual requests (planned command `pnpm search:reconcile`). Coalesce overlapping requests and retain a pending full-scan request until served. Database reads and writes happen in activities.

1. Read the committed watermark from `search_state`. Before the first page, capture the upper bound once as `(now() AT TIME ZONE 'UTC')::timestamp(3)` to match the UTC values Prisma writes to `product.updated_at` regardless of the database session's time zone. Scan `watermark - 5 minutes <= updated_at < upper` in ascending `(updated_at, id)` order. Page strictly after the last tuple. Preserve millisecond precision and both bounds across retries and continue-as-new. The five-minute overlap accommodates clock skew between the writer and database as well as late commits. The first run and nightly full scan omit the lower bound to catch older changes.
2. Compare the current URL with the thumbnail link. For a changed URL, admit the asset and attach its fence using `attachThumbnail`. The link can exist before embedding succeeds. Repair can then finish the asset independently. For a removed image use `detachThumbnail`. Both methods lock the product and recheck its URL. Attachment then locks affected assets in ascending ID order. Never hold these locks while calling storage or Temporal.
3. On transient failure, persist one pending entry per product in `search_state` under `thumbnail:<productId>` with its next retry time and attempt count. Persist only the product ID and retry metadata. Every run processes due entries independently of the time window and rereads the product. Back off from one minute to at most one hour. A changed URL or stale fence requires a fresh read. Clear the entry on convergence, product deletion, suppression or terminal failure. A new URL is a new identity and can proceed immediately. Count suppressed and terminal outcomes separately. Attachment retries never reset the embedding budget.
4. Advance the watermark to the captured upper bound only after every page has either converged or durably recorded its outstanding items. If persisting a retry fails, fail the run and keep the old watermark. Never advance on a partial scan or move the watermark backwards. Replaying a completed attachment is safe.

### Repository contract

Call `openWindow` once and carry its ISO UTC bounds through the run. Read `page(window, after)` in order, starting with a null cursor. Each page contains at most 500 product IDs and timestamps. Read each current URL inside the activity with `current(productId)`. Call `finishPage(window, page, retryIds)` only after handling every item, including an empty final page. Pass the returned page cursor to the next read after the transaction commits.

The final transaction advances `reconcile:thumbnails` alongside the last retry changes. Earlier pages only record retries and clear resolved entries. Replaying the same failure in a window leaves its attempt count unchanged. An edit with a different `updated_at` bypasses the previous backoff and starts a fresh count on failure. The retry entry stores the revision timestamp, window, due time and count. Product URLs stay in the catalog.

### Temporal handoff

Start `reconcileProductAssets` with one shared workflow ID on the `search` queue. A `requestFullScan` signal sets a pending flag. The workflow finishes the current scan, then starts a full scan with fresh bounds using continue-as-new. Every 100 pages, or earlier if Temporal requests it, the workflow carries the current window, last committed cursor, progress counters and pending flag into a new run. The `reconciliationProgress` query reports the current scan's counters.

A newly admitted asset starts or signals `ingestAsset` on `search` with ID `ingest-<assetId>`, input `{ assetId, generation }` and signal `requestGeneration(generation)`. Reused admissions only need a link. If the initial signal never reaches Temporal, the admission deadline lets repair recover it. Keep the worker offline until both handlers are registered.

Run `pnpm turbo run test --filter=@projectx/search` after generating the Prisma client. The tests exercise Temporal histories with repository doubles. They inspect the ingestion start and signal without executing ingestion. Database tests cover the checkpoint transaction separately.

## Acceptance cases for steps 4.2 and 4.3

- Race identical admissions, replay signals out of order and crash between admission and signalling. Verify one generation, eventual repair and no resurrection after deletion.
- Lose the publication response, replace the source and complete the old copy late. Verify the current object survives and the old key ages out.
- Exercise a 500-item bulk batch with an interactive arrival, worker shutdown and queue timeout. Check dispatch counts, task queues and the 256 KiB result limit.
- Repeat a scan in UTC and a non-UTC session. Verify identical bounds for the same instant, inclusion of the lower boundary and deferral of a row at the upper boundary to the next scan.
- Page through identical timestamps and fail an attachment for longer than five minutes. Verify recovery without another product edit. Fail the retry write and verify the cursor stays put.

## Resume ingestion from the current generation

Read `ingestionSource(fence)` inside the activity. Keep the origin URL and bytes out of workflow history. For `download`, write the bytes to a fresh private `staging/<uuid>` key before calling `recordStaging(fence, key)`. Use the key returned by the transaction. If another download won, discard only the losing copy. After a lost response, read the source again before discarding any copy.

A `staged` result takes precedence over the origin. Keep that copy until `markStored` commits. A reserved object key alone cannot prove the copy completed. A `stored` result can proceed to embedding and an `embedded` result ends the run. Stop obsolete work on a deleted or superseded generation. Deletion and restore both clear the staging reference. Restore fetches the origin again.
