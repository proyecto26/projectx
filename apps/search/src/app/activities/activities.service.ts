import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  SearchRepositoryService,
  type ThumbnailCursor,
  ThumbnailReconciliationService,
  type ThumbnailWindow,
} from "@projectx/db";
import { cancellationSignal, getClient, heartbeat } from "@temporalio/activity";

type Outcome =
  | "unchanged"
  | "attached"
  | "detached"
  | "suppressed"
  | "terminal"
  | "retry";

async function reconcileOne(
  productId: number,
  scans: ThumbnailReconciliationService,
  assets: SearchRepositoryService,
): Promise<Outcome> {
  const product = await scans.current(productId);
  if (!product || product.imageUrl === product.linkedUrl) return "unchanged";
  const url = product.imageUrl;
  if (url === null) {
    const result = await assets.detachThumbnail(productId);
    return result.ok ? "detached" : "retry";
  }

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
    await getClient().workflow.signalWithStart("ingestAsset", {
      workflowId: `ingest-${assetId}`,
      taskQueue: "search",
      args: [fence],
      signal: "requestGeneration",
      signalArgs: [generation],
    });
  }
  const result = await assets.attachThumbnail(productId, fence, url);
  return result.ok ? "attached" : "retry";
}

@Injectable()
export class ActivitiesService {
  constructor(
    @Inject(ThumbnailReconciliationService)
    private readonly scans: ThumbnailReconciliationService,
    @Inject(SearchRepositoryService)
    private readonly assets: SearchRepositoryService,
  ) {}

  openThumbnailWindow(full: boolean) {
    return this.scans.openWindow(full);
  }

  async reconcileThumbnailPage(
    window: ThumbnailWindow,
    after: ThumbnailCursor | null,
  ) {
    const page = await this.scans.page(window, after);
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
      let outcome: Outcome;
      try {
        outcome = await reconcileOne(productId, this.scans, this.assets);
      } catch {
        signal.throwIfAborted();
        outcome = "retry";
      }
      counts[outcome]++;
      if (outcome === "retry") failed.push(productId);
      heartbeat({ productId });
    }
    signal.throwIfAborted();
    // A checkpoint failure must fail the activity. Retrying the same page is safe.
    await this.scans.finishPage(window, page, failed);
    return { next: page.next, counts };
  }
}
