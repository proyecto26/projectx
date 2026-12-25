import type { ThumbnailCursor, ThumbnailWindow } from "@projectx/db";
import {
  ActivityFailure,
  continueAsNew,
  defineQuery,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import type { ActivitiesService } from "../app/activities/activities.service";

const { openThumbnailWindow } = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "60s",
  retry: { maximumAttempts: 3 },
});
const { reconcileThumbnailPage } = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "5m",
  heartbeatTimeout: "60s",
  retry: { maximumAttempts: 3 },
});

type Counts = Awaited<
  ReturnType<ActivitiesService["reconcileThumbnailPage"]>
>["counts"];
type ScanInput = {
  full?: boolean;
  resume?: {
    window: ThumbnailWindow;
    after: ThumbnailCursor;
    counts: Counts;
    pendingFull: boolean;
  };
};

export const requestFullScan = defineSignal("requestFullScan");
export const reconciliationProgress = defineQuery<Counts>(
  "reconciliationProgress",
);

export async function reconcileProductAssets(
  input: ScanInput = {},
): Promise<Counts> {
  const counts = input.resume?.counts ?? {
    unchanged: 0,
    attached: 0,
    detached: 0,
    suppressed: 0,
    terminal: 0,
    retry: 0,
  };
  let pendingFull = input.resume?.pendingFull ?? false;
  setHandler(requestFullScan, () => {
    pendingFull = true;
  });
  setHandler(reconciliationProgress, () => counts);
  try {
    const window =
      input.resume?.window ?? (await openThumbnailWindow(input.full ?? false));
    let after = input.resume?.after ?? null;
    for (let pages = 1; ; pages++) {
      const page = await reconcileThumbnailPage(window, after);
      for (const key of Object.keys(counts) as (keyof Counts)[])
        counts[key] += page.counts[key];
      if (!page.next) break;
      after = page.next;
      if (pages >= 100 || workflowInfo().continueAsNewSuggested) {
        return continueAsNew<typeof reconcileProductAssets>({
          resume: { window, after, counts, pendingFull },
        });
      }
    }
  } catch (error) {
    // The retry of a failed run starts from its input, which a signal never
    // reaches. A run that already has the request there fails normally.
    if (
      !pendingFull ||
      input.full ||
      !(error instanceof ActivityFailure) ||
      isCancellation(error)
    )
      throw error;
  }
  if (pendingFull)
    return continueAsNew<typeof reconcileProductAssets>({ full: true });
  return counts;
}
