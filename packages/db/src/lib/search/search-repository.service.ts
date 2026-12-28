import { Inject, Injectable, Logger } from "@nestjs/common";

import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../prisma.service";
import {
  EMBEDDED_TEXT,
  fusedProducts,
  pendingTexts,
  productEmbeddings,
  SEARCH_STATEMENT_TIMEOUT,
  searchTransaction,
  trigramProducts,
  vectorProducts,
} from "./product-search";

/**
 * Storage and queries for visual search (docs/ai/search/VISUAL_SEARCH.md).
 *
 * Every write to an asset or its child rows runs in one transaction that
 * first locks the asset row and checks the generation the caller expects.
 * Admission and deletion bump the generation under the same lock, so work
 * started for an older generation finds a mismatch and writes nothing.
 *
 * Lock order everywhere: product row, then asset rows by ascending id. No
 * object store call happens inside a transaction.
 *
 * Each asset owns its object. The key names the asset, the generation it was
 * published in and the hash, and is recorded before the object is written.
 * Generations only grow, so a key the asset leaves (replacement, deletion)
 * is never referenced again: the orphan sweep deletes its object once it is
 * old enough (unreferencedObjects).
 */

type Tx = Prisma.TransactionClient;

/** Vector size of the v1 embedding profile */
export const EMBEDDING_DIMS = 768;
/** Dispatches per generation before an asset is left failed */
export const MAX_ATTEMPTS = 5;
/** When repair picks up an asset whose workflow never finished */
const REPAIR_AFTER = "15 minutes";
/** What a step must hold to write an asset */
export type Fence = { assetId: number; generation: number };

export type FenceRejection = "missing" | "deleted" | "stale";

export type Fenced<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason:
        | FenceRejection
        | "not_ready"
        | "url_changed"
        | "content_changed"
        | "no_source"
        /** Failed with no retry left; only success or a new generation changes it */
        | "terminal";
    };

/** `asset.error_code`, a closed set; `asset.error` keeps the detail */
export const ERROR_CODES = [
  "origin_denied",
  "fetch_failed",
  "fetch_timeout",
  "storage_unavailable",
  "object_missing",
  "staging_expired",
  "too_large",
  "decode_failed",
  "unsupported_image",
  "inference_failed",
  "attempts_exhausted",
  "dispatch_failed",
  "profile_mismatch",
  "unknown",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type FailureInput = {
  code: ErrorCode;
  /** Full diagnostic, kept in the database only (first 2,000 characters) */
  message: string;
  retryable: boolean;
};

/** Why a dispatch left an item out */
export type DispatchExclusion =
  | FenceRejection
  | "embedded"
  | "terminal"
  | "not_due"
  | "attempts_exhausted";

export type DispatchResult = {
  /** Items the dispatcher may schedule */
  included: Fence[];
  excluded: { fence: Fence; reason: DispatchExclusion }[];
};

/** What the embedding activity needs to embed one item (read without a lock) */
export type EmbeddingInput = {
  /** The published object, which also identifies the content (null before publication) */
  storageKey: string | null;
  status: string;
  storedAt: Date | null;
  /** False once the asset is terminal (failed, no deadline) */
  retryable: boolean;
  /** The current generation has an embedding for the profile */
  embedded: boolean;
  /**
   * The asset's current failure was recorded by this dispatch: a restart of
   * the same dispatch leaves it to the next one (repair, after its backoff)
   */
  failedInDispatch: boolean;
};

/** An item's state at the end of a batch, read from the database */
export type ItemOutcome =
  | { fence: Fence; outcome: "embedded" }
  | {
      fence: Fence;
      outcome: "failed";
      errorCode: ErrorCode | null;
      retryable: boolean;
    }
  | {
      fence: Fence;
      outcome: "skipped";
      reason: FenceRejection | "not_ready" | "pending";
    };

export type EmbeddingProfileInput = {
  model: string;
  modelRevision: string;
  dims: number;
  /** Weights variant, e.g. q4 */
  dtype: string;
  /** Inference runtime and version, e.g. transformers.js@4.3.2 */
  runtime: string;
  documentTemplate: string;
  queryPrompt?: string | null;
  imageTokenBudget?: number | null;
};

export type AdmitAssetInput = {
  source: string;
  externalId: string;
  /** Fingerprint of the content to ingest. A retry with the same key reuses the generation. */
  admissionKey?: string | null;
  originUrl?: string | null;
  stagingKey?: string | null;
  sourceUrl?: string | null;
  license?: string | null;
  credit?: string | null;
  name?: string | null;
  description?: string | null;
  tags?: string[];
};

export type Admission =
  | { kind: "admitted"; assetId: number; generation: number; reused: boolean }
  /** Same content as the current generation, which failed with no retry left */
  | {
      kind: "terminal";
      assetId: number;
      generation: number;
      errorCode: ErrorCode | null;
    }
  /** The (source, externalId) was deleted: only an explicit restore admits it again */
  | { kind: "suppressed"; assetId: number };

/** Only the activity handling the bytes should see an origin URL. */
export type IngestionSource =
  | { kind: "failed" }
  | { kind: "download"; originUrl: string }
  | { kind: "staged"; stagingKey: string }
  | { kind: "stored" }
  | { kind: "embedded" };

export type ObjectInput = {
  sha256: string;
  /** File extension without the dot, e.g. webp */
  ext: string;
  contentType: string;
  bytes: number;
  width?: number | null;
  height?: number | null;
  colors?: string[];
};

export type PublishedObject = {
  /** Where to write the bytes; pass it to markStored, writeEmbedding and markFailed */
  storageKey: string;
  /**
   * The generation to continue with. Replacing content the asset already had
   * starts a new generation, so work and search sessions for the old bytes
   * are fenced out.
   */
  generation: number;
  /** False when the asset already pointed at this content */
  changed: boolean;
};

export type SearchFilters = {
  /** 0..1, cosine similarity */
  minSimilarity?: number;
  /** Dominant color names, any of them */
  colors?: string[];
  licenses?: string[];
  /** Product categories (product search only) */
  categories?: string[];
  /** Estimated price range, inclusive (product search only) */
  minPrice?: number;
  maxPrice?: number;
  /** A product to leave out, e.g. the one others are compared with (product search only) */
  excludeProductId?: number;
};

export type AssetHit = {
  assetId: number;
  generation: number;
  similarity: number;
  storageKey: string;
};

export type ProductVectorHit = {
  productId: number;
  assetId: number;
  generation: number;
  similarity: number;
  /** The indexed thumbnail, which is what was scored */
  storageKey: string;
};

export type PendingText = {
  productId: number;
  text: string;
  textHash: string;
};

export type ProductLexicalHit = { productId: number; trigram: number };

export type ProductSearchOptions = SearchFilters & {
  text?: string;
  vector?: {
    embedding: readonly number[];
    /** Also compares the text of the products, for the mean of both */
    textEmbedding?: readonly number[];
    profileId: number;
  };
  /** Final result count. Neither branch is truncated to the page size. */
  limit?: number;
};

export type ProductSearchHit = {
  productId: number;
  score: number;
  vectorRank: number | null;
  lexicalRank: number | null;
  similarity: number | null;
  lexicalScore: number | null;
  lexicalSource: "fts" | "trigram" | null;
  assetId: number | null;
  generation: number | null;
  storageKey: string | null;
};

export type AssetSearchOptions = SearchFilters & {
  profileId: number;
  limit: number;
  /** HNSW candidate list size, at least `limit` */
  efSearch?: number;
  /** Upper bound on tuples an iterative scan visits */
  maxScanTuples?: number;
  /** Discourage exact plans, so tests exercise the HNSW path on small data */
  preferIndex?: boolean;
};

type LockedAsset = {
  id: number;
  ingest_generation: number;
  deleted_at: Date | null;
  sha256: string | null;
  storage_key: string | null;
  staging_key: string | null;
  status: string;
  stored_at: Date | null;
  next_attempt_at: Date | null;
  attempts: number;
};

/** Failed with no deadline: no retry left */
const isTerminal = (row: Pick<LockedAsset, "status" | "next_attempt_at">) =>
  row.status === "failed" && row.next_attempt_at === null;

// v1 maintains one registered profile. Use the same predicate for discovery
// and for the fresh read after locking, including assets without product links.
function repairCandidate(profileId: number) {
  return Prisma.sql`
    EXISTS (SELECT 1 FROM embedding_profile WHERE id = ${profileId})
    AND a.deleted_at IS NULL AND (
      (a.status <> 'embedded' AND a.next_attempt_at <= now())
      OR (a.status = 'embedded' AND NOT EXISTS (
        SELECT 1 FROM asset_embedding e
        WHERE e.asset_id = a.id AND e.profile_id = ${profileId}
          AND e.ingest_generation = a.ingest_generation
      ))
    )`;
}

const RETRYABLE = new Set(["40P01", "40001"]);

/**
 * SQLSTATE of a database error. Prisma wraps it: its own code (e.g. P2010)
 * is on the outside, the driver's code is in `cause.originalCode`.
 */
export function sqlState(error: unknown): string | undefined {
  const isSqlState = (value: unknown): value is string =>
    typeof value === "string" && /^[0-9A-Z]{5}$/.test(value);
  for (const key of ["originalCode", "sqlState", "code"]) {
    const seen = new Set<unknown>();
    const visit = (value: unknown, depth: number): string | undefined => {
      if (typeof value !== "object" || value === null || depth > 5) return;
      if (seen.has(value)) return;
      seen.add(value);
      const record = value as Record<string, unknown>;
      // Prisma's own codes look like P2010, never a driver SQLSTATE here
      if (
        isSqlState(record[key]) &&
        !(key === "code" && /^P2\d{3}$/.test(record[key]))
      ) {
        return record[key];
      }
      for (const child of ["cause", "meta", "driverAdapterError"]) {
        const found = visit(record[child], depth + 1);
        if (found) return found;
      }
      return;
    };
    const found = visit(error, 0);
    if (found) return found;
  }
  return;
}

export const toVector = (values: readonly number[]): string => {
  if (values.length !== EMBEDDING_DIMS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMS} dimensions, got ${values.length}`,
    );
  }
  for (const value of values) {
    if (!Number.isFinite(value))
      throw new Error("Vector has a non-finite value");
  }
  return `[${values.join(",")}]`;
};

function checkStagingKey(stagingKey: string) {
  if (
    !/^staging\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(stagingKey)
  )
    throw new Error("Invalid staging key");
}

/** One set of bytes of one asset generation: never reused */
export const storageKeyOf = (
  assetId: number,
  generation: number,
  sha256: string,
  ext: string,
) => `assets/${assetId}-${generation}-${sha256}.${ext}`;

@Injectable()
export class SearchRepositoryService {
  private logger = new Logger(SearchRepositoryService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Runs a transaction, retrying deadlocks and serialization failures */
  private async transaction<T>(
    name: string,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(work, {
          maxWait: 10_000,
          timeout: 30_000,
        });
      } catch (error) {
        const code = sqlState(error);
        if (!code || !RETRYABLE.has(code) || attempt >= 3) throw error;
        this.logger.warn(
          `${name}: retrying after ${code} (attempt ${attempt})`,
        );
        await new Promise((resolve) =>
          setTimeout(resolve, 20 * attempt + Math.random() * 50),
        );
      }
    }
  }

  private async lockAsset(tx: Tx, assetId: number) {
    const [row] = await tx.$queryRaw<LockedAsset[]>`
      SELECT id, ingest_generation, deleted_at, sha256, storage_key, staging_key, status::text AS status, stored_at,
        next_attempt_at, attempts
      FROM asset WHERE id = ${assetId} FOR UPDATE`;
    return row;
  }

  /** Locks several assets, in ascending id order (see the lock order above) */
  private async lockAssets(tx: Tx, fences: readonly Fence[]) {
    const ids = [...new Set(fences.map((f) => f.assetId))].sort(
      (a, b) => a - b,
    );
    const rows = await tx.$queryRaw<LockedAsset[]>`
      SELECT id, ingest_generation, deleted_at, sha256, storage_key, staging_key, status::text AS status, stored_at,
        next_attempt_at, attempts
      FROM asset WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`;
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** Why a dispatch can't touch this item, or null if it can */
  private static dispatchBlocker(
    row: LockedAsset | undefined,
    fence: Fence,
  ): DispatchExclusion | null {
    if (!row) return "missing";
    if (row.deleted_at) return "deleted";
    if (row.ingest_generation !== fence.generation) return "stale";
    if (row.status === "embedded") return "embedded";
    if (isTerminal(row)) return "terminal";
    return null;
  }

  /** A new generation starts with a fresh attempt budget */
  private async resetDispatches(tx: Tx, assetId: number) {
    await tx.$executeRaw`DELETE FROM asset_dispatch WHERE asset_id = ${assetId}`;
  }

  /** Locks the asset and checks the caller's generation */
  private async checkFence(
    tx: Tx,
    fence: Fence,
  ): Promise<{ row: LockedAsset } | { reason: FenceRejection }> {
    const row = await this.lockAsset(tx, fence.assetId);
    if (!row) return { reason: "missing" };
    if (row.deleted_at) return { reason: "deleted" };
    if (row.ingest_generation !== fence.generation) return { reason: "stale" };
    return { row };
  }

  async ensureProfile(profile: EmbeddingProfileInput): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ id: number }[]>`
      INSERT INTO embedding_profile
        (model, model_revision, dims, dtype, runtime, document_template, query_prompt, image_token_budget)
      VALUES (${profile.model}, ${profile.modelRevision}, ${profile.dims},
        ${profile.dtype}, ${profile.runtime},
        ${profile.documentTemplate}, ${profile.queryPrompt ?? null}, ${profile.imageTokenBudget ?? null})
      ON CONFLICT (model, model_revision, dims, dtype, runtime, document_template) DO NOTHING
      RETURNING id`;
    if (row) return row.id;
    const [existing] = await this.prisma.$queryRaw<
      {
        id: number;
        query_prompt: string | null;
        image_token_budget: number | null;
      }[]
    >`
      SELECT id, query_prompt, image_token_budget FROM embedding_profile
      WHERE model = ${profile.model} AND model_revision = ${profile.modelRevision}
        AND dims = ${profile.dims} AND dtype = ${profile.dtype}
        AND runtime = ${profile.runtime} AND document_template = ${profile.documentTemplate}`;
    // Stored vectors were made with these settings: changing them is a new profile
    if (
      existing.query_prompt !== (profile.queryPrompt ?? null) ||
      existing.image_token_budget !== (profile.imageTokenBudget ?? null)
    ) {
      throw new Error(
        `Embedding profile ${existing.id} exists with other settings; register a new model revision instead`,
      );
    }
    return existing.id;
  }

  /**
   * Creates the asset row, or starts a new generation of an existing one.
   * The row exists before anything is downloaded, so a crash at any later
   * step leaves something repair can find.
   */
  async admitAsset(input: AdmitAssetInput): Promise<Admission> {
    return this.transaction("admitAsset", async (tx) => {
      const [created] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO asset (source, external_id, admission_key, origin_url, staging_key,
          source_url, license, credit, name, description, tags,
          ingest_generation, status, next_attempt_at)
        VALUES (${input.source}, ${input.externalId}, ${input.admissionKey ?? null},
          ${input.originUrl ?? null}, ${input.stagingKey ?? null}, ${input.sourceUrl ?? null},
          ${input.license ?? null}, ${input.credit ?? null}, ${input.name ?? null},
          ${input.description ?? null}, ${input.tags ?? []},
          1, 'admitted', now() + ${REPAIR_AFTER}::interval)
        ON CONFLICT (source, external_id) DO NOTHING
        RETURNING id`;
      if (created) {
        return {
          kind: "admitted",
          assetId: created.id,
          generation: 1,
          reused: false,
        };
      }

      const [existing] = await tx.$queryRaw<
        (LockedAsset & {
          admission_key: string | null;
          error_code: ErrorCode | null;
        })[]
      >`
        SELECT id, ingest_generation, deleted_at, sha256, storage_key, staging_key, status::text AS status, stored_at,
          next_attempt_at, attempts, admission_key, error_code
        FROM asset WHERE source = ${input.source} AND external_id = ${input.externalId}
        FOR UPDATE`;
      if (existing.deleted_at)
        return { kind: "suppressed", assetId: existing.id };

      // Same content again (a retried request or a concurrent duplicate):
      // the current generation, whatever its status. A failed asset keeps its
      // attempts and deadline; a terminal one stays terminal.
      if (input.admissionKey && existing.admission_key === input.admissionKey) {
        if (isTerminal(existing)) {
          return {
            kind: "terminal",
            assetId: existing.id,
            generation: existing.ingest_generation,
            errorCode: existing.error_code,
          };
        }
        return {
          kind: "admitted",
          assetId: existing.id,
          generation: existing.ingest_generation,
          reused: true,
        };
      }

      // New content: the old vector must never be served with it
      await tx.$executeRaw`DELETE FROM asset_embedding WHERE asset_id = ${existing.id}`;
      await this.resetDispatches(tx, existing.id);
      const [updated] = await tx.$queryRaw<{ ingest_generation: number }[]>`
        UPDATE asset SET
          ingest_generation = ingest_generation + 1,
          status = 'admitted', stored_at = NULL, error = NULL, error_code = NULL, attempts = 0,
          next_attempt_at = now() + ${REPAIR_AFTER}::interval,
          admission_key = ${input.admissionKey ?? null},
          origin_url = ${input.originUrl ?? null},
          staging_key = ${input.stagingKey ?? null},
          source_url = COALESCE(${input.sourceUrl ?? null}, source_url),
          license = COALESCE(${input.license ?? null}, license),
          credit = COALESCE(${input.credit ?? null}, credit),
          name = COALESCE(${input.name ?? null}, name),
          description = COALESCE(${input.description ?? null}, description),
          tags = COALESCE(${input.tags ?? null}, tags),
          updated_at = now()
        WHERE id = ${existing.id}
        RETURNING ingest_generation`;
      return {
        kind: "admitted",
        assetId: existing.id,
        generation: updated.ingest_generation,
        reused: false,
      };
    });
  }

  /**
   * Repair invariant: a successful step that leaves the asset short of
   * `embedded` (re)schedules repair, whatever an overlapping failure set.
   * A terminal failure after storage is about these very bytes and stays.
   */
  private async scheduleRepair(tx: Tx, assetId: number) {
    await tx.$executeRaw`
      UPDATE asset SET next_attempt_at = GREATEST(
          COALESCE(next_attempt_at, now() + ${REPAIR_AFTER}::interval),
          now() + ${REPAIR_AFTER}::interval)
      WHERE id = ${assetId} AND status <> 'embedded'
        AND NOT (status = 'failed' AND next_attempt_at IS NULL AND stored_at IS NOT NULL)`;
  }

  /**
   * The current publication if `fence` is the generation a replacement with
   * these bytes started from, so the caller can continue with it.
   */
  private async resumeReplacement(
    tx: Tx,
    fence: Fence,
    sha256: string,
    stagingKey: string | null,
  ): Promise<PublishedObject | null> {
    const [row] = await tx.$queryRaw<
      { storage_key: string; ingest_generation: number }[]
    >`
      SELECT storage_key, ingest_generation FROM asset
      WHERE id = ${fence.assetId} AND deleted_at IS NULL
        AND replaced_from_generation = ${fence.generation}
        AND ingest_generation = ${fence.generation} + 1
        AND staging_key IS NOT DISTINCT FROM ${stagingKey}::text
        AND sha256 = ${sha256} AND storage_key IS NOT NULL`;
    if (!row) return null;
    return {
      storageKey: row.storage_key,
      generation: row.ingest_generation,
      changed: true,
    };
  }

  /** A reserved storage key alone does not mean the copy completed. */
  async ingestionSource(
    fence: Fence,
    dispatchId?: string,
  ): Promise<Fenced<IngestionSource>> {
    const [row] = await this.prisma.$queryRaw<
      {
        ingest_generation: number;
        deleted_at: Date | null;
        stored_at: Date | null;
        status: string;
        next_attempt_at: Date | null;
        staging_key: string | null;
        origin_url: string | null;
        failed_dispatch: boolean;
      }[]
    >`
      SELECT ingest_generation, deleted_at, stored_at, status::text AS status,
        next_attempt_at, staging_key, origin_url,
        EXISTS (SELECT 1 FROM asset_dispatch d WHERE d.asset_id=asset.id
          AND d.ingest_generation=asset.ingest_generation AND d.dispatch_id=${dispatchId ?? null}
          AND d.failed_at IS NOT NULL) AS failed_dispatch
      FROM asset WHERE id = ${fence.assetId}`;
    if (!row) return { ok: false, reason: "missing" };
    if (row.deleted_at) return { ok: false, reason: "deleted" };
    if (row.ingest_generation !== fence.generation)
      return { ok: false, reason: "stale" };
    if (isTerminal(row)) return { ok: false, reason: "terminal" };
    if (row.status === "embedded")
      return { ok: true, value: { kind: "embedded" } };
    if (row.stored_at) return { ok: true, value: { kind: "stored" } };
    if (row.failed_dispatch) return { ok: true, value: { kind: "failed" } };
    if (row.staging_key)
      return {
        ok: true,
        value: { kind: "staged", stagingKey: row.staging_key },
      };
    if (row.origin_url)
      return {
        ok: true,
        value: { kind: "download", originUrl: row.origin_url },
      };
    return { ok: false, reason: "no_source" };
  }

  /** First completed download wins. Always use the returned key, including
   * after a lost response or when another download committed first. */
  async recordStaging(
    fence: Fence,
    stagingKey: string,
  ): Promise<Fenced<string>> {
    checkStagingKey(stagingKey);
    return this.transaction("recordStaging", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      if (isTerminal(fenced.row)) return { ok: false, reason: "terminal" };
      if (fenced.row.stored_at !== null) return { ok: false, reason: "stale" };
      const [source] = await tx.$queryRaw<
        { staging_key: string | null; has_origin: boolean }[]
      >`
        SELECT staging_key, COALESCE(origin_url, '') <> '' AS has_origin FROM asset WHERE id=${fence.assetId}`;
      if (source.staging_key) return { ok: true, value: source.staging_key };
      if (!source.has_origin) return { ok: false, reason: "no_source" };
      await tx.$executeRaw`
        UPDATE asset SET staging_key=${stagingKey}, updated_at=now()
        WHERE id=${fence.assetId}`;
      return { ok: true, value: stagingKey };
    });
  }

  /** Only after the store confirms the selected staging object is missing.
   * A late response must leave a newer download or completed publication alone. */
  async expireStaging(
    fence: Fence,
    stagingKey: string,
    dispatchId: string,
  ): Promise<Fenced<"download" | "expired">> {
    return this.transaction("expireStaging", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      if (isTerminal(fenced.row)) return { ok: false, reason: "terminal" };
      if (fenced.row.stored_at !== null) return { ok: false, reason: "stale" };
      const [source] = await tx.$queryRaw<{ has_origin: boolean }[]>`
        UPDATE asset SET staging_key = NULL, updated_at = now()
        WHERE id = ${fence.assetId} AND staging_key = ${stagingKey}
        RETURNING COALESCE(origin_url, '') <> '' AS has_origin`;
      if (!source) return { ok: false, reason: "content_changed" };
      if (source.has_origin) return { ok: true, value: "download" };

      await tx.$executeRaw`
        UPDATE asset SET status = 'failed', error_code = 'staging_expired',
          error = 'Staging object expired without an origin URL', next_attempt_at = NULL
        WHERE id = ${fence.assetId}`;
      await tx.$executeRaw`
        UPDATE asset_dispatch SET failed_at = now()
        WHERE asset_id = ${fence.assetId} AND ingest_generation = ${fence.generation}
          AND dispatch_id = ${dispatchId}`;
      return { ok: true, value: "expired" };
    });
  }

  /**
   * Records the asset's content and returns the key to write it at. Call
   * before writing the object, so the key is referenced (and kept by the
   * orphan sweep) before the object exists; the write is idempotent (same
   * bytes, same key). Different bytes than the asset already had start a new
   * generation with a new key; the old object becomes an orphan.
   */
  async publishObject(
    fence: Fence,
    object: ObjectInput,
    stagingKey: string | null = null,
    refresh?: { productId: number; sourceImageUrl: string },
  ): Promise<Fenced<PublishedObject>> {
    if (!/^[0-9a-f]{64}$/.test(object.sha256))
      throw new Error("Invalid sha256");
    if (!/^[a-z0-9]{1,8}$/.test(object.ext))
      throw new Error("Invalid extension");

    if (refresh) checkStagingKey(stagingKey ?? "");
    return this.transaction("publishObject", async (tx) => {
      // Refresh follows the same product-before-asset lock order as attachment.
      if (refresh) {
        const [product] = await tx.$queryRaw<{ image_url: string | null }[]>`
          SELECT image_url FROM product WHERE id = ${refresh.productId} FOR UPDATE`;
        if (product?.image_url !== refresh.sourceImageUrl)
          return { ok: false, reason: "url_changed" };
      }
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) {
        if (refresh) return { ok: false, reason: fenced.reason };
        // A retry of a replacement that committed but whose caller never
        // learned it: same bytes, from the generation the replacement left
        if (fenced.reason !== "stale")
          return { ok: false, reason: fenced.reason };
        const resumed = await this.resumeReplacement(
          tx,
          fence,
          object.sha256,
          stagingKey,
        );
        if (!resumed) return { ok: false, reason: "stale" };
        await this.scheduleRepair(tx, fence.assetId);
        return { ok: true, value: resumed };
      }
      const previousKey = fenced.row.storage_key;
      if (refresh) {
        const [link] = await tx.$queryRaw<{ product_id: number }[]>`
          SELECT pa.product_id FROM product_asset pa JOIN asset a ON a.id=pa.asset_id
          WHERE pa.product_id=${refresh.productId} AND pa.role='thumbnail'
            AND pa.asset_id=${fence.assetId} AND pa.source_image_url=${refresh.sourceImageUrl}
            AND a.source='product' AND a.external_id=pa.source_image_url AND a.origin_url=pa.source_image_url`;
        if (!link) return { ok: false, reason: "url_changed" };
        if (
          !previousKey ||
          fenced.row.status !== "embedded" ||
          fenced.row.staging_key !== null ||
          fenced.row.sha256 === object.sha256
        )
          return { ok: false, reason: "content_changed" };
      } else if (fenced.row.staging_key !== stagingKey) {
        // A download can expire and be replaced without advancing the generation.
        return { ok: false, reason: "content_changed" };
      }

      // Same bytes as the current content (a retry, or an admission that
      // fetched the same image again): keep its key
      if (previousKey !== null && fenced.row.sha256 === object.sha256) {
        await this.scheduleRepair(tx, fence.assetId);
        return {
          ok: true,
          value: {
            storageKey: previousKey,
            generation: fence.generation,
            changed: false,
          },
        };
      }

      // Different bytes: whatever was embedded or stored before no longer
      // applies, and replacing content is a new generation
      const replacing = previousKey === null ? 0 : 1;
      const generation = fence.generation + replacing;
      const storageKey = storageKeyOf(
        fence.assetId,
        generation,
        object.sha256,
        object.ext,
      );
      await tx.$executeRaw`DELETE FROM asset_embedding WHERE asset_id = ${fence.assetId}`;
      if (replacing) await this.resetDispatches(tx, fence.assetId);
      await tx.$executeRaw`
        UPDATE asset SET sha256 = ${object.sha256}, storage_key = ${storageKey}, staging_key = ${stagingKey},
          content_type = ${object.contentType}, bytes = ${object.bytes},
          width = ${object.width ?? null}, height = ${object.height ?? null},
          colors = ${object.colors ?? []},
          status = 'admitted', stored_at = NULL,
          content_revision = content_revision + ${replacing},
          ingest_generation = ${generation},
          replaced_from_generation = CASE WHEN ${replacing} = 1
            THEN ${fence.generation} ELSE replaced_from_generation END,
          attempts = CASE WHEN ${replacing} = 1 THEN 0 ELSE attempts END,
          error = CASE WHEN ${replacing} = 1 THEN NULL ELSE error END,
          error_code = CASE WHEN ${replacing} = 1 THEN NULL ELSE error_code END,
          -- Same generation: a dispatch's later deferral is kept; a new one starts over
          next_attempt_at = CASE WHEN ${replacing} = 1
            THEN now() + ${REPAIR_AFTER}::interval
            ELSE GREATEST(next_attempt_at, now() + ${REPAIR_AFTER}::interval) END,
          updated_at = now()
        WHERE id = ${fence.assetId}`;
      return { ok: true, value: { storageKey, generation, changed: true } };
    });
  }

  /**
   * The object at `storageKey` is written: the staging copy can go. Fails
   * with `content_changed` if the asset was pointed at other bytes meanwhile.
   */
  async markStored(
    fence: Fence,
    storageKey: string,
    stagingKey: string | null = null,
  ): Promise<Fenced<null>> {
    return this.transaction("markStored", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      if (fenced.row.storage_key === null)
        return { ok: false, reason: "not_ready" };
      if (fenced.row.storage_key !== storageKey) {
        return { ok: false, reason: "content_changed" };
      }
      // A repeated completion must not move an embedded asset back
      if (fenced.row.status === "embedded" || fenced.row.status === "stored") {
        return { ok: true, value: null };
      }
      if (fenced.row.staging_key !== stagingKey)
        return { ok: false, reason: "content_changed" };
      // A terminal failure about these stored bytes stays terminal
      if (isTerminal(fenced.row) && fenced.row.stored_at !== null) {
        return { ok: false, reason: "terminal" };
      }
      await tx.$executeRaw`
        UPDATE asset SET status = 'stored', stored_at = now(), staging_key = NULL,
          error = NULL, error_code = NULL,
          -- Stored but not embedded yet: repair stays scheduled until writeEmbedding,
          -- whatever an earlier (overlapping) failure set; a later deadline (a
          -- dispatch's deferral) is kept
          next_attempt_at = GREATEST(next_attempt_at, now() + ${REPAIR_AFTER}::interval),
          updated_at = now()
        WHERE id = ${fence.assetId}`;
      return { ok: true, value: null };
    });
  }

  /**
   * Stores the vector computed from the bytes at `storageKey`. A vector for bytes the
   * asset no longer points at is rejected with `content_changed`.
   * `duplicate`: this generation already had a vector for the profile (another
   * attempt embedded the same item), counted as `duplicate_inference`.
   */
  async writeEmbedding(
    fence: Fence,
    storageKey: string,
    profileId: number,
    embedding: readonly number[],
  ): Promise<Fenced<{ duplicate: boolean }>> {
    const vector = toVector(embedding);
    return this.transaction("writeEmbedding", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      const { row } = fenced;
      // Success wins: a failure recorded for the same stored bytes (by an
      // overlapping attempt, retryable or not) doesn't stop this vector
      const storedBytes =
        row.status === "stored" ||
        row.status === "embedded" ||
        (row.status === "failed" && row.stored_at !== null);
      if (row.storage_key === null || !storedBytes) {
        return { ok: false, reason: "not_ready" };
      }
      if (row.storage_key !== storageKey)
        return { ok: false, reason: "content_changed" };
      const [existing] = await tx.$queryRaw<{ duplicate: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM asset_embedding
          WHERE asset_id = ${fence.assetId} AND profile_id = ${profileId}
            AND ingest_generation = ${fence.generation}) AS duplicate`;
      await tx.$executeRaw`
        INSERT INTO asset_embedding (asset_id, profile_id, input_revision, ingest_generation, embedding)
        SELECT ${fence.assetId}, ${profileId}, content_revision, ${fence.generation}, ${vector}::halfvec(768)
        FROM asset WHERE id = ${fence.assetId}
        ON CONFLICT (asset_id, profile_id) DO UPDATE SET
          input_revision = EXCLUDED.input_revision,
          ingest_generation = EXCLUDED.ingest_generation,
          embedding = EXCLUDED.embedding,
          created_at = now()`;
      await tx.$executeRaw`
        UPDATE asset SET status = 'embedded', error = NULL, error_code = NULL,
          next_attempt_at = NULL, updated_at = now()
        WHERE id = ${fence.assetId}`;
      return { ok: true, value: { duplicate: existing.duplicate } };
    });
  }

  /**
   * Records a failure on the content it was about: the `storageKey` the
   * attempt worked on, or null for a failure before publication (download,
   * validation). A late failure for
   * other bytes, a pre-publication failure after the bytes were stored, or
   * any failure after the asset was embedded changes nothing; a terminal
   * failure stays as it is (`terminal`).
   *
   * Doesn't count attempts (beginAttempt counts dispatches). A retryable
   * failure keeps a deadline, with backoff from the attempts so far, even at
   * the cap: the next dispatch, usually repair, terminalizes it.
   *
   * `dispatchId`: the dispatch that processed the item. Its dispatch row
   * records the failure, so a restart of that dispatch doesn't retry the
   * item before its backoff (EmbeddingInput.failedInDispatch).
   */
  async markFailed(
    fence: Fence,
    storageKey: string | null,
    failure: FailureInput,
    dispatchId?: string,
    expectedStagingKey?: string | null,
  ): Promise<Fenced<{ attempts: number; nextAttemptAt: Date | null }>> {
    if (!ERROR_CODES.includes(failure.code)) {
      throw new Error(`Unknown error code: ${failure.code}`);
    }
    return this.transaction("markFailed", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      const { row: current } = fenced;
      // An earlier inspection cannot fail or discard a replacement download.
      if (
        expectedStagingKey !== undefined &&
        current.staging_key !== expectedStagingKey
      )
        return { ok: false, reason: "content_changed" };
      // Stored or embedded content can't have failed before publication
      if (
        current.status === "embedded" ||
        (storageKey === null && current.stored_at !== null)
      ) {
        return { ok: false, reason: "stale" };
      }
      if (storageKey !== null && current.storage_key !== storageKey) {
        return { ok: false, reason: "content_changed" };
      }
      if (isTerminal(current)) return { ok: false, reason: "terminal" };
      const [row] = await tx.$queryRaw<
        { attempts: number; next_attempt_at: Date | null }[]
      >`
        UPDATE asset SET status = 'failed', error = ${failure.message.slice(0, 2000)},
          error_code = ${failure.code},
          staging_key = CASE WHEN ${expectedStagingKey !== undefined && !failure.retryable} THEN NULL ELSE staging_key END,
          next_attempt_at = CASE
            WHEN ${failure.retryable}
            THEN now() + make_interval(mins => power(2, GREATEST(attempts, 1))::int)
            ELSE NULL END,
          updated_at = now()
        WHERE id = ${fence.assetId}
        RETURNING attempts, next_attempt_at`;
      if (dispatchId !== undefined) {
        await tx.$executeRaw`
          UPDATE asset_dispatch SET failed_at = now()
          WHERE asset_id = ${fence.assetId} AND ingest_generation = ${fence.generation}
            AND dispatch_id = ${dispatchId}`;
      }
      return {
        ok: true,
        value: { attempts: row.attempts, nextAttemptAt: row.next_attempt_at },
      };
    });
  }

  /** A read-only page. Every scheduled scan starts again at the lowest ID. */
  async repairPage(profileId: number, afterId = 0, size = 500) {
    const limit = clampInt(size, 1, 500, 500);
    const rows = await this.prisma.$queryRaw<Fence[]>`
      SELECT a.id AS "assetId", a.ingest_generation AS generation
      FROM asset a WHERE a.id > ${afterId} AND ${repairCandidate(profileId)}
      ORDER BY a.id LIMIT ${limit + 1}`;
    const items = rows.slice(0, limit);
    return {
      items,
      next: rows.length > limit ? items[limit - 1].assetId : null,
    };
  }

  /**
   * Counts one attempt per dispatch and defers repair while the work is
   * queued or running (EMBEDDINGS_SERVICE.md, Failures). Call before
   * scheduling, with the same `dispatchId` on every retry that didn't reach
   * the work: an existing dispatch is never counted twice and stays included,
   * even when it was the one that reached the cap. A new dispatch for an
   * asset already at MAX_ATTEMPTS terminalizes it (`attempts_exhausted`).
   * For scheduled repair only, pass the maintained profile. A fresh dispatch
   * must still be due or missing its vector after the asset locks are held.
   * Ordinary dispatches continue to skip every embedded row.
   */
  async beginAttempt(
    fences: readonly Fence[],
    dispatchId: string,
    deferSeconds: number,
    repair?: { profileId: number },
  ): Promise<DispatchResult> {
    if (!dispatchId || dispatchId.length > 128) {
      throw new Error("dispatchId must be 1 to 128 characters");
    }
    if (!Number.isFinite(deferSeconds) || deferSeconds <= 0) {
      throw new Error("deferSeconds must be positive");
    }
    if (fences.length === 0) return { included: [], excluded: [] };
    return this.transaction("beginAttempt", async (tx) => {
      const rows = await this.lockAssets(tx, fences);
      // A writer may have committed a vector while we waited on FOR UPDATE.
      // Read it in a new statement so we see that commit under READ COMMITTED.
      let due: Set<number> | undefined;
      if (repair) {
        const candidates = await tx.$queryRaw<{ id: number }[]>`
          SELECT a.id FROM asset a WHERE a.id = ANY(${[...rows.keys()]}::int[])
            AND ${repairCandidate(repair.profileId)}`;
        due = new Set(candidates.map((row) => row.id));
      }
      const result: DispatchResult = { included: [], excluded: [] };
      let open: Fence[] = [];
      for (const fence of fences) {
        const reason = SearchRepositoryService.dispatchBlocker(
          rows.get(fence.assetId),
          fence,
        );
        if (reason && !(reason === "embedded" && due?.has(fence.assetId)))
          result.excluded.push({ fence, reason });
        else open.push(fence);
      }
      if (open.length === 0) return result;

      const openIds = open.map((f) => f.assetId);
      const seen = await tx.$queryRaw<{ asset_id: number }[]>`
        SELECT d.asset_id FROM asset_dispatch d JOIN asset a
          ON a.id = d.asset_id AND a.ingest_generation = d.ingest_generation
        WHERE d.dispatch_id = ${dispatchId} AND d.asset_id = ANY(${openIds}::int[])`;
      const counted = new Set(seen.map((r) => r.asset_id));

      if (due) {
        // A replay sees the deadline set by its own first dispatch.
        open = open.filter((fence) => {
          if (due.has(fence.assetId) || counted.has(fence.assetId)) return true;
          result.excluded.push({ fence, reason: "not_due" });
          return false;
        });
        // Reopen missing vectors under the same fence and attempt budget.
        const missing = open.filter(
          (f) => rows.get(f.assetId)?.status === "embedded",
        );
        if (missing.length) {
          await tx.$executeRaw`UPDATE asset SET status = 'stored'
            WHERE id = ANY(${missing.map((f) => f.assetId)}::int[])`;
        }
      }

      const fresh: Fence[] = [];
      const exhausted: Fence[] = [];
      for (const fence of open) {
        if (counted.has(fence.assetId)) continue;
        const row = rows.get(fence.assetId) as LockedAsset;
        (row.attempts >= MAX_ATTEMPTS ? exhausted : fresh).push(fence);
      }
      if (fresh.length > 0) {
        const ids = fresh.map((f) => f.assetId);
        const generations = fresh.map((f) => f.generation);
        await tx.$executeRaw`
          INSERT INTO asset_dispatch (asset_id, ingest_generation, dispatch_id)
          SELECT asset_id, ingest_generation, ${dispatchId}
          FROM unnest(${ids}::int[], ${generations}::int[]) AS t(asset_id, ingest_generation)
          ON CONFLICT DO NOTHING`;
        await tx.$executeRaw`
          UPDATE asset SET attempts = attempts + 1 WHERE id = ANY(${ids}::int[])`;
      }
      if (exhausted.length > 0) {
        await tx.$executeRaw`
          UPDATE asset SET status = 'failed', error_code = 'attempts_exhausted',
            error = ${`No attempts left after ${MAX_ATTEMPTS} dispatches`},
            next_attempt_at = NULL, updated_at = now()
          WHERE id = ANY(${exhausted.map((f) => f.assetId)}::int[])`;
        for (const fence of exhausted) {
          result.excluded.push({ fence, reason: "attempts_exhausted" });
        }
      }
      const exhaustedIds = new Set(exhausted.map((f) => f.assetId));
      result.included = open.filter((f) => !exhaustedIds.has(f.assetId));
      await this.deferDeadlines(
        tx,
        result.included.map((f) => f.assetId),
        deferSeconds,
      );
      return result;
    });
  }

  /** Only ever moves a deadline later */
  private async deferDeadlines(tx: Tx, ids: number[], seconds: number) {
    if (ids.length === 0) return;
    await tx.$executeRaw`
      UPDATE asset SET next_attempt_at = GREATEST(
          COALESCE(next_attempt_at, now() + make_interval(secs => ${seconds})),
          now() + make_interval(secs => ${seconds})),
        updated_at = now()
      WHERE id = ANY(${ids}::int[])`;
  }

  /**
   * Pushes the repair deadline of items still being worked on (called from
   * the activity's heartbeat cadence). No attempt is counted; embedded,
   * terminal, deleted and stale items are left alone. Returns how many moved.
   */
  async deferRepair(
    fences: readonly Fence[],
    deferSeconds: number,
  ): Promise<number> {
    if (!Number.isFinite(deferSeconds) || deferSeconds <= 0) {
      throw new Error("deferSeconds must be positive");
    }
    if (fences.length === 0) return 0;
    return this.transaction("deferRepair", async (tx) => {
      const rows = await this.lockAssets(tx, fences);
      const ids = fences
        .filter(
          (f) =>
            !SearchRepositoryService.dispatchBlocker(rows.get(f.assetId), f),
        )
        .map((f) => f.assetId);
      await this.deferDeadlines(tx, ids, deferSeconds);
      return ids.length;
    });
  }

  /**
   * Makes the assets that queued work holds due for repair now, for a Temporal
   * server that lost its state: a bulk dispatch defers repair for hours and
   * nothing would finish it. Shorter deadlines stay, because they may be the
   * backoff of a failure, and releasing those would spend the attempts early.
   * Work that is still active keeps its workflow ID, so repair skips it.
   */
  async releaseDispatches(): Promise<number> {
    return this.transaction(
      "releaseDispatches",
      (tx) => tx.$executeRaw`
        WITH pending AS (
          SELECT id FROM asset
          WHERE deleted_at IS NULL AND status <> 'embedded'
            -- The longest backoff of markFailed
            AND next_attempt_at > now() + make_interval(mins => power(2, ${MAX_ATTEMPTS}::int)::int)
          ORDER BY id FOR UPDATE
        )
        UPDATE asset a SET next_attempt_at = now(), updated_at = now()
        FROM pending WHERE a.id = pending.id`,
    );
  }

  /**
   * A dispatcher gave up (its retry budget spent, or a non-retryable outcome):
   * the items it dispatched that are still pending become terminal with
   * `code`. A profile mismatch says nothing about the item, so its attempt is
   * given back and repair retries it once the workers run the right profile. Embedded items are
   * untouched (success wins). Returns the fences that failed.
   */
  async exhaustAttempts(
    fences: readonly Fence[],
    dispatchId: string,
    code: Extract<ErrorCode, "dispatch_failed" | "profile_mismatch">,
  ): Promise<Fence[]> {
    if (fences.length === 0) return [];
    return this.transaction("exhaustAttempts", async (tx) => {
      const rows = await this.lockAssets(tx, fences);
      const open = fences.filter(
        (f) => !SearchRepositoryService.dispatchBlocker(rows.get(f.assetId), f),
      );
      if (open.length === 0) return [];
      // Only the latest dispatch counted for the generation may give up on an
      // item: a newer (overlapping) dispatch owns its outcome, and a dispatch
      // that was never counted for this generation owns nothing
      const owned = await tx.$queryRaw<{ asset_id: number }[]>`
        SELECT d.asset_id FROM asset_dispatch d
        JOIN unnest(${open.map((f) => f.assetId)}::int[], ${open.map((f) => f.generation)}::int[])
          AS t(asset_id, ingest_generation)
          ON t.asset_id = d.asset_id AND t.ingest_generation = d.ingest_generation
        WHERE d.dispatch_id = ${dispatchId}
          AND NOT EXISTS (SELECT 1 FROM asset_dispatch n
            WHERE n.asset_id = d.asset_id AND n.ingest_generation = d.ingest_generation
              AND n.seq > d.seq)`;
      const ownedIds = new Set(owned.map((r) => r.asset_id));
      const pending = open.filter((f) => ownedIds.has(f.assetId));
      if (pending.length > 0) {
        const mismatch = code === "profile_mismatch";
        // Without its row, a repeated call can't give the attempt back twice
        if (mismatch)
          await tx.$executeRaw`
            DELETE FROM asset_dispatch WHERE dispatch_id = ${dispatchId}
              AND asset_id = ANY(${pending.map((f) => f.assetId)}::int[])`;
        await tx.$executeRaw`
          UPDATE asset SET status = 'failed', error_code = ${code},
            attempts = GREATEST(attempts - ${mismatch ? 1 : 0}::int, 0),
            error = ${`Dispatch ${dispatchId} gave up`.slice(0, 2000)},
            next_attempt_at = CASE WHEN ${mismatch}
              THEN now() + ${REPAIR_AFTER}::interval END,
            updated_at = now()
          WHERE id = ANY(${pending.map((f) => f.assetId)}::int[])`;
      }
      return pending;
    });
  }

  /** What the embedding activity reads before embedding an item (no lock) */
  async embeddingInput(
    fence: Fence,
    profileId: number,
    dispatchId?: string,
  ): Promise<Fenced<EmbeddingInput>> {
    const [row] = await this.prisma.$queryRaw<
      {
        ingest_generation: number;
        deleted_at: Date | null;
        storage_key: string | null;
        status: string;
        stored_at: Date | null;
        next_attempt_at: Date | null;
        embedded: boolean;
        failed_in_dispatch: boolean;
      }[]
    >`
      SELECT a.ingest_generation, a.deleted_at, a.storage_key,
        a.status::text AS status, a.stored_at, a.next_attempt_at,
        EXISTS (SELECT 1 FROM asset_embedding e
          WHERE e.asset_id = a.id AND e.profile_id = ${profileId}
            AND e.ingest_generation = a.ingest_generation) AS embedded,
        (a.status = 'failed' AND EXISTS (SELECT 1 FROM asset_dispatch d
          WHERE d.asset_id = a.id AND d.ingest_generation = a.ingest_generation
            AND d.dispatch_id = ${dispatchId ?? null} AND d.failed_at IS NOT NULL))
          AS failed_in_dispatch
      FROM asset a
      WHERE a.id = ${fence.assetId}`;
    if (!row) return { ok: false, reason: "missing" };
    if (row.deleted_at) return { ok: false, reason: "deleted" };
    if (row.ingest_generation !== fence.generation)
      return { ok: false, reason: "stale" };
    return {
      ok: true,
      value: {
        storageKey: row.storage_key,
        status: row.status,
        storedAt: row.stored_at,
        retryable: !isTerminal(row),
        embedded: row.embedded,
        failedInDispatch: row.failed_in_dispatch,
      },
    };
  }

  /**
   * Each item's state for `profileId`, whoever wrote it: the result of a
   * batch is defined by the database, so it is the same whether or not an
   * attempt crashed in between. One read for the whole batch.
   */
  async batchOutcome(
    fences: readonly Fence[],
    profileId: number,
  ): Promise<ItemOutcome[]> {
    if (fences.length === 0) return [];
    const ids = [...new Set(fences.map((f) => f.assetId))];
    const rows = await this.prisma.$queryRaw<
      {
        id: number;
        ingest_generation: number;
        deleted_at: Date | null;
        status: string;
        stored_at: Date | null;
        next_attempt_at: Date | null;
        error_code: ErrorCode | null;
        embedded: boolean;
      }[]
    >`
      SELECT a.id, a.ingest_generation, a.deleted_at, a.status::text AS status,
        a.stored_at, a.next_attempt_at, a.error_code,
        EXISTS (SELECT 1 FROM asset_embedding e
          WHERE e.asset_id = a.id AND e.profile_id = ${profileId}
            AND e.ingest_generation = a.ingest_generation) AS embedded
      FROM asset a WHERE a.id = ANY(${ids}::int[])`;
    const byId = new Map(rows.map((row) => [row.id, row]));
    return fences.map((fence): ItemOutcome => {
      const row = byId.get(fence.assetId);
      if (!row) return { fence, outcome: "skipped", reason: "missing" };
      if (row.deleted_at)
        return { fence, outcome: "skipped", reason: "deleted" };
      if (row.ingest_generation !== fence.generation)
        return { fence, outcome: "skipped", reason: "stale" };
      if (row.embedded) return { fence, outcome: "embedded" };
      if (row.status === "failed") {
        return {
          fence,
          outcome: "failed",
          errorCode: row.error_code,
          retryable: row.next_attempt_at !== null,
        };
      }
      if (row.stored_at === null)
        return { fence, outcome: "skipped", reason: "not_ready" };
      return { fence, outcome: "skipped", reason: "pending" };
    });
  }

  /**
   * Tombstones the asset: removes its links and embeddings and drops its
   * object reference, so the orphan sweep deletes the object later.
   * Takes the expected generation, so a delayed delete can't remove content
   * that was re-admitted after it was requested.
   */
  async deleteAsset(fence: Fence): Promise<Fenced<{ generation: number }>> {
    return this.transaction("deleteAsset", async (tx) => {
      const fenced = await this.checkFence(tx, fence);
      if ("reason" in fenced) return { ok: false, reason: fenced.reason };
      await tx.$executeRaw`DELETE FROM product_asset WHERE asset_id = ${fence.assetId}`;
      await tx.$executeRaw`DELETE FROM asset_embedding WHERE asset_id = ${fence.assetId}`;
      await this.resetDispatches(tx, fence.assetId);
      const [row] = await tx.$queryRaw<{ ingest_generation: number }[]>`
        UPDATE asset SET deleted_at = now(), stored_at = NULL, staging_key = NULL, ingest_generation = ingest_generation + 1,
          sha256 = NULL, storage_key = NULL, content_type = NULL, bytes = NULL,
          width = NULL, height = NULL, colors = '{}',
          next_attempt_at = NULL, updated_at = now()
        WHERE id = ${fence.assetId}
        RETURNING ingest_generation`;
      return { ok: true, value: { generation: row.ingest_generation } };
    });
  }

  /**
   * Clears a tombstone and admits a new generation, which re-fetches the
   * bytes from `origin_url`. Deletion dropped the staging copy and the
   * object reference, so an asset without an origin (an upload) can't be restored:
   * it has to be uploaded again (`no_source`).
   */
  async restoreAsset(assetId: number): Promise<Fenced<Fence>> {
    return this.transaction("restoreAsset", async (tx) => {
      const row = await this.lockAsset(tx, assetId);
      if (!row) return { ok: false, reason: "missing" };
      if (!row.deleted_at) return { ok: false, reason: "stale" };
      const [{ origin_url }] = await tx.$queryRaw<
        { origin_url: string | null }[]
      >`
        SELECT origin_url FROM asset WHERE id = ${assetId}`;
      if (origin_url === null) return { ok: false, reason: "no_source" };
      await this.resetDispatches(tx, assetId);
      const [updated] = await tx.$queryRaw<{ ingest_generation: number }[]>`
        UPDATE asset SET deleted_at = NULL, staging_key = NULL, ingest_generation = ingest_generation + 1,
          status = 'admitted', stored_at = NULL, error = NULL, error_code = NULL, attempts = 0,
          admission_key = NULL,
          next_attempt_at = now() + ${REPAIR_AFTER}::interval, updated_at = now()
        WHERE id = ${assetId}
        RETURNING ingest_generation`;
      return {
        ok: true,
        value: { assetId, generation: updated.ingest_generation },
      };
    });
  }

  /**
   * Makes the asset the product's thumbnail, if the product still shows the
   * image the asset was ingested from. A slower run for an older image URL
   * gets `url_changed` and writes nothing.
   */
  async attachThumbnail(
    productId: number,
    fence: Fence,
    sourceImageUrl: string,
  ): Promise<Fenced<null>> {
    return this.transaction("attachThumbnail", async (tx) => {
      const [product] = await tx.$queryRaw<{ image_url: string | null }[]>`
        SELECT image_url FROM product WHERE id = ${productId} FOR UPDATE`;
      if (!product) return { ok: false, reason: "missing" };
      if (product.image_url !== sourceImageUrl) {
        return { ok: false, reason: "url_changed" };
      }
      const outgoing = await tx.$queryRaw<{ asset_id: number }[]>`
        SELECT asset_id FROM product_asset
        WHERE product_id = ${productId} AND role = 'thumbnail'`;
      const ids = [
        ...new Set([fence.assetId, ...outgoing.map((r) => r.asset_id)]),
      ].sort((a, b) => a - b);
      let incoming: { row: LockedAsset } | { reason: FenceRejection } = {
        reason: "missing",
      };
      for (const id of ids) {
        if (id === fence.assetId) incoming = await this.checkFence(tx, fence);
        else await this.lockAsset(tx, id);
      }
      if ("reason" in incoming) return { ok: false, reason: incoming.reason };

      await tx.$executeRaw`
        DELETE FROM product_asset WHERE product_id = ${productId} AND role = 'thumbnail'`;
      await tx.$executeRaw`
        INSERT INTO product_asset (product_id, asset_id, role, position, source_image_url)
        VALUES (${productId}, ${fence.assetId}, 'thumbnail', 0, ${sourceImageUrl})`;
      return { ok: true, value: null };
    });
  }

  /**
   * For a product whose image was removed. The asset stays in the corpus.
   * A delayed run after the product got a new image does nothing.
   */
  async detachThumbnail(productId: number): Promise<Fenced<null>> {
    return this.transaction("detachThumbnail", async (tx) => {
      const [product] = await tx.$queryRaw<{ image_url: string | null }[]>`
        SELECT image_url FROM product WHERE id = ${productId} FOR UPDATE`;
      if (!product) return { ok: false, reason: "missing" };
      if (product.image_url !== null)
        return { ok: false, reason: "url_changed" };
      await tx.$executeRaw`
        DELETE FROM product_asset WHERE product_id = ${productId} AND role = 'thumbnail'`;
      return { ok: true, value: null };
    });
  }

  /**
   * For the orphan sweep: which of these keys (objects listed under
   * `assets/`) no asset holds, in any status. Read after listing, and delete
   * only objects older than the publish timeout bound (1 day): publication
   * records the key before writing, and a key an asset left is never
   * referenced again, so an unreferenced old object can't become live.
   * On a database error, delete nothing.
   */
  async unreferencedObjects(storageKeys: readonly string[]): Promise<string[]> {
    if (storageKeys.length === 0) return [];
    const rows = await this.prisma.$queryRaw<{ storage_key: string }[]>`
      SELECT k.storage_key FROM unnest(${[...storageKeys]}::text[]) AS k(storage_key)
      WHERE NOT EXISTS (SELECT 1 FROM asset a WHERE a.storage_key = k.storage_key)`;
    return rows.map((row) => row.storage_key).sort();
  }

  /** The asset search query, shared by searchAssets and explainAssetSearch */
  private assetSearch(
    embedding: readonly number[],
    options: AssetSearchOptions,
  ) {
    const vector = toVector(embedding);
    // Integers within fixed bounds: two of them go into SET LOCAL as text
    const limit = clampInt(options.limit, 1, 200, 200);
    const efSearch = clampInt(options.efSearch, limit, 1000, 200);
    const maxScanTuples = clampInt(
      options.maxScanTuples,
      1000,
      MAX_SCAN_TUPLES,
      20_000,
    );
    const colors = options.colors?.length ? options.colors : null;
    const licenses = options.licenses?.length ? options.licenses : null;
    // SET LOCAL can't take parameters; the values are clamped integers
    const settings = [
      `SET LOCAL hnsw.ef_search = ${efSearch}`,
      `SET LOCAL hnsw.max_scan_tuples = ${maxScanTuples}`,
      "SET LOCAL hnsw.iterative_scan = relaxed_order",
      // A search past this is no longer useful to anyone waiting for it
      `SET LOCAL statement_timeout = '${SEARCH_STATEMENT_TIMEOUT}'`,
      ...(options.preferIndex
        ? ["seqscan", "bitmapscan", "sort"].map(
            (plan) => `SET LOCAL enable_${plan} = off`,
          )
        : []),
    ];
    const query = Prisma.sql`
      SELECT asset_id, generation, similarity, storage_key FROM (
        SELECT a.id AS asset_id, e.ingest_generation AS generation,
          1 - (e.embedding <=> ${vector}::halfvec(768)) AS similarity,
          a.storage_key
        FROM asset_embedding e
        JOIN asset a ON a.id = e.asset_id
        WHERE e.profile_id = ${options.profileId}
          AND e.ingest_generation = a.ingest_generation
          AND a.status = 'embedded' AND a.deleted_at IS NULL
          AND (${colors}::text[] IS NULL OR a.colors && ${colors}::text[])
          AND (${licenses}::text[] IS NULL OR a.license = ANY(${licenses}::text[]))
        ORDER BY e.embedding <=> ${vector}::halfvec(768)
        LIMIT ${limit}
      ) candidates
      ORDER BY similarity DESC, asset_id`;
    return { limit, settings, query };
  }

  /**
   * Nearest assets over the whole corpus (HNSW). Relaxed-order iterative
   * scans keep going past filtered-out rows, but don't return rows in exact
   * order, so an outer query re-sorts them. On a small corpus the planner may
   * prefer an exact scan, which is also correct.
   */
  async searchAssets(
    embedding: readonly number[],
    options: AssetSearchOptions,
  ): Promise<{ hits: AssetHit[]; partial: boolean }> {
    const { limit, settings, query } = this.assetSearch(embedding, options);
    const minSimilarity = options.minSimilarity ?? -1;
    const rows = await this.prisma.$transaction(async (tx) => {
      for (const setting of settings) await tx.$executeRawUnsafe(setting);
      return tx.$queryRaw<
        {
          asset_id: number;
          generation: number;
          similarity: number;
          storage_key: string;
        }[]
      >(query);
    });

    return {
      // Below the threshold after the nearest ones: nothing further can pass
      hits: rows
        .filter((row) => row.similarity >= minSimilarity)
        .map((row) => ({
          assetId: row.asset_id,
          generation: row.generation,
          similarity: row.similarity,
          storageKey: row.storage_key,
        })),
      // The scan budget ran out, or fewer eligible assets exist than asked for
      partial: rows.length < limit,
    };
  }

  /**
   * The plan of an asset search, for the debug panel and tests.
   * `preferIndex` discourages the other plans, to show whether the query
   * can use the HNSW index at all.
   */
  async explainAssetSearch(
    embedding: readonly number[],
    options: AssetSearchOptions,
  ): Promise<string> {
    const { settings, query } = this.assetSearch(embedding, options);
    return this.prisma.$transaction(async (tx) => {
      for (const setting of settings) await tx.$executeRawUnsafe(setting);
      const rows = await tx.$queryRaw<{ "QUERY PLAN": string }[]>(
        Prisma.sql`EXPLAIN ${query}`,
      );
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
  }

  private productQuery<T>(query: Prisma.Sql): Promise<T[]> {
    return searchTransaction(this.prisma, (tx) => tx.$queryRaw<T[]>(query));
  }

  /** Both branches read the same snapshot, including the FTS fallback decision. */
  async searchProducts(
    options: ProductSearchOptions,
  ): Promise<ProductSearchHit[]> {
    const text = options.text?.trim();
    if (!text && !options.vector) return [];
    const vector = options.vector
      ? vectorProducts(
          toVector(options.vector.embedding),
          options.vector.profileId,
          options,
          200,
          options.vector.textEmbedding &&
            toVector(options.vector.textEmbedding),
        )
      : undefined;
    return this.productQuery<ProductSearchHit>(
      fusedProducts(
        text,
        vector,
        options,
        clampInt(options.limit, 1, 200, 200),
      ),
    );
  }

  /**
   * The stored vectors of a product's current thumbnail and text. Null when
   * the product doesn't exist, and a null vector until it is indexed.
   */
  async productEmbeddings(
    productId: number,
    profileId: number,
  ): Promise<{ image: number[] | null; text: number[] | null } | null> {
    const [row] = await this.productQuery<{
      image: string | null;
      text: string | null;
    }>(productEmbeddings(productId, profileId));
    if (!row) return null;
    // pgvector writes a vector as a JSON array
    return {
      image: row.image && JSON.parse(row.image),
      text: row.text && JSON.parse(row.text),
    };
  }

  /** The next products, by ID, whose text needs an embedding */
  pendingTexts(profileId: number, afterId: number, limit: number) {
    return this.productQuery<PendingText>(
      pendingTexts(profileId, afterId, limit),
    );
  }

  /** Writes nothing when the product was deleted or its text changed meanwhile */
  async writeTextEmbedding(
    { productId, textHash }: Omit<PendingText, "text">,
    profileId: number,
    embedding: readonly number[],
  ): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO product_text_embedding (product_id, profile_id, text_hash, embedding)
      SELECT p.id, ${profileId}, ${textHash}, ${toVector(embedding)}::halfvec(768)
      FROM product p WHERE p.id = ${productId} AND md5(${EMBEDDED_TEXT}) = ${textHash}
      ON CONFLICT (product_id, profile_id) DO UPDATE
      SET text_hash = EXCLUDED.text_hash, embedding = EXCLUDED.embedding`;
  }

  /** Exact search over current linked thumbnails, independent of the corpus HNSW index. */
  async searchProductsByVector(
    embedding: readonly number[],
    options: SearchFilters & { profileId: number; limit?: number },
  ): Promise<ProductVectorHit[]> {
    return this.productQuery<ProductVectorHit>(
      vectorProducts(
        toVector(embedding),
        options.profileId,
        options,
        clampInt(options.limit, 1, 200, 200),
      ),
    );
  }

  /** Trigram-only lookup for callers that need raw distances without fusion. */
  async searchProductsByText(
    text: string,
    options: Omit<SearchFilters, "minSimilarity"> & { limit?: number } = {},
  ): Promise<ProductLexicalHit[]> {
    return this.productQuery<ProductLexicalHit>(
      trigramProducts(text, options, clampInt(options.limit, 1, 200, 200)),
    );
  }
}

/** Upper bound for hnsw.max_scan_tuples: the scan cost cap a caller can't raise */
export const MAX_SCAN_TUPLES = 100_000;

/**
 * `value` as an integer within [min, max]; `fallback` (also clamped) when it
 * is missing or not a finite number
 */
export function clampInt(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  const n =
    typeof value === "number" && Number.isFinite(value)
      ? Math.trunc(value)
      : fallback;
  return Math.min(max, Math.max(min, n));
}
