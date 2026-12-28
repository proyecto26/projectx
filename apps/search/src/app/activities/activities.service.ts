import { createHash } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  type Fence,
  SearchRepositoryService,
  type ThumbnailCursor,
  ThumbnailReconciliationService,
  type ThumbnailWindow,
} from "@projectx/db";
import {
  cancellationSignal,
  getClient,
  heartbeat,
  log,
} from "@temporalio/activity";

import { refreshThumbnail, type ThumbnailSource } from "./refresh-thumbnail";

export const THUMBNAIL_SOURCE = Symbol("THUMBNAIL_SOURCE");

type Outcome =
  | "unchanged"
  | "attached"
  | "detached"
  | "suppressed"
  | "terminal"
  | "retry";

async function ingest(fence: Fence) {
  const { assetId, generation } = fence;
  await getClient().workflow.signalWithStart("ingestAsset", {
    workflowId: `ingest-${assetId}`,
    taskQueue: "search",
    // The first scan admits the whole catalog, which would exhaust the
    // short timeout of the interactive queue
    args: [{ ...fence, lane: "bulk" }],
    signal: "requestGeneration",
    signalArgs: [generation],
  });
}

async function reconcileOne(
  productId: number,
  scans: ThumbnailReconciliationService,
  assets: SearchRepositoryService,
  source?: ThumbnailSource,
): Promise<Outcome> {
  let operation = "current";
  try {
    const product = await scans.current(productId);
    if (!product) return "unchanged";
    const { imageUrl: url } = product;
    if (url === product.linkedUrl) {
      const { assetId, generation, sha256 } = product;
      if (!source || !url || !assetId || !generation || !sha256)
        return "unchanged";
      operation = "refreshThumbnail";
      const pulse = setInterval(() => heartbeat({ productId }), 10_000);
      try {
        const fresh = await refreshThumbnail(
          source,
          assets,
          { assetId, generation },
          sha256,
          productId,
          url,
          cancellationSignal(),
        );
        if (!fresh) return "unchanged";
        operation = "signalWithStart";
        await ingest(fresh);
        return "attached";
      } finally {
        clearInterval(pulse);
      }
    }
    if (url === null) {
      operation = "detachThumbnail";
      const result = await assets.detachThumbnail(productId);
      return result.ok ? "detached" : "retry";
    }

    operation = "admitAsset";
    const admission = await assets.admitAsset({
      source: "product",
      externalId: url,
      admissionKey: createHash("sha256").update(url).digest("hex"),
      originUrl: url,
    });
    if (admission.kind !== "admitted") return admission.kind;
    const { assetId, generation } = admission;
    const fence = { assetId, generation };
    // Reusing an admission preserves its dispatch budget and repair deadline.
    // The repair scan covers crashes between the commit and signalWithStart.
    if (!admission.reused) {
      operation = "signalWithStart";
      await ingest(fence);
    }
    operation = "attachThumbnail";
    const result = await assets.attachThumbnail(productId, fence, url);
    return result.ok ? "attached" : "retry";
  } catch (error) {
    cancellationSignal().throwIfAborted();
    // Raw messages and stacks may contain signed URLs or database parameters.
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    const name = error instanceof Error ? error.name : typeof error;
    log.warn("Thumbnail reconciliation failed", {
      productId,
      operation,
      errorType: /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) ? name : "unknown",
      errorCode:
        typeof code === "number" ||
        (typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code))
          ? code
          : undefined,
    });
    // A failed origin check leaves the old thumbnail eligible for the next
    // full scan. The minute retry queue is for unresolved links only.
    return operation === "refreshThumbnail" ? "unchanged" : "retry";
  }
}

@Injectable()
export class ActivitiesService {
  constructor(
    @Inject(ThumbnailReconciliationService)
    private readonly scans: ThumbnailReconciliationService,
    @Inject(SearchRepositoryService)
    private readonly assets: SearchRepositoryService,
    @Optional()
    @Inject(THUMBNAIL_SOURCE)
    private readonly source?: ThumbnailSource,
  ) {}

  async tombstoneAsset(
    fence: Fence,
  ): Promise<"deleted" | "already_deleted" | "stale" | "missing"> {
    const result = await this.assets.deleteAsset(fence);
    if (result.ok) return "deleted";
    // A previous attempt may have committed before its response was lost.
    if (result.reason === "deleted") return "already_deleted";
    if (result.reason === "stale" || result.reason === "missing")
      return result.reason;
    throw new Error("Unexpected asset deletion outcome");
  }

  openThumbnailWindow(full: boolean) {
    return this.scans.openWindow(full);
  }

  async reconcileThumbnailPage(
    window: ThumbnailWindow,
    after: ThumbnailCursor | null,
  ) {
    // A full page can fetch replacement images. Bound the work within the
    // five-minute activity timeout even if every origin is slow.
    const source = window.full ? this.source : undefined;
    const page = source
      ? await this.scans.page(window, after, 4)
      : await this.scans.page(window, after);
    const counts: Record<Outcome, number> = {
      unchanged: 0,
      attached: 0,
      detached: 0,
      suppressed: 0,
      terminal: 0,
      retry: 0,
    };
    const failed: number[] = [];
    const signal = cancellationSignal();
    for (const { productId } of page.items) {
      signal.throwIfAborted();
      const outcome = await reconcileOne(
        productId,
        this.scans,
        this.assets,
        source,
      );
      counts[outcome]++;
      if (outcome === "retry") failed.push(productId);
      heartbeat({ productId });
    }
    signal.throwIfAborted();
    // A checkpoint failure must fail the activity. Retrying the same page is safe.
    await this.scans.finishPage(window, page, failed);
    return { next: page.next, counts };
  }

  repairPage(profileId: number, afterId: number) {
    return this.assets.repairPage(profileId, afterId);
  }

  async beginRepair(fence: Fence, dispatchId: string, profileId: number) {
    const { included } = await this.assets.beginAttempt(
      [fence],
      dispatchId,
      900,
      { profileId },
    );
    return included;
  }

  async beginEmbedding(
    items: Fence[],
    dispatchId: string,
    deferSeconds: number,
  ) {
    const { included } = await this.assets.beginAttempt(
      items,
      dispatchId,
      deferSeconds,
    );
    return included;
  }

  async exhaustEmbedding(
    items: Fence[],
    dispatchId: string,
    code: "dispatch_failed" | "profile_mismatch",
  ) {
    await this.assets.exhaustAttempts(items, dispatchId, code);
  }

  embeddingOutcomes(items: Fence[], profileId: number) {
    return this.assets.batchOutcome(items, profileId);
  }
}
