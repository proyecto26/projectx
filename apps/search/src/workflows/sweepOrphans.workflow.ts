import {
  continueAsNew,
  proxyActivities,
  workflowInfo,
} from "@temporalio/workflow";
import type { createSweepPage } from "../app/activities/sweep-page";

const { sweepPage } = proxyActivities<{
  sweepPage: ReturnType<typeof createSweepPage>;
}>({
  startToCloseTimeout: "10m",
  heartbeatTimeout: "60s",
  retry: { maximumAttempts: 3 },
});

/**
 * Daily removal of published objects without an asset. Returns the count,
 * without those a page deleted before it failed and was retried.
 */
export async function sweepOrphans(
  input: { after: string | null; deleted: number } = {
    after: null,
    deleted: 0,
  },
): Promise<number> {
  let { after, deleted } = input;
  for (let pages = 1; ; pages++) {
    const page = await sweepPage(after);
    deleted += page.deleted;
    after = page.next;
    if (after === null) return deleted;
    if (pages >= 100 || workflowInfo().continueAsNewSuggested)
      return continueAsNew<typeof sweepOrphans>({ after, deleted });
  }
}
