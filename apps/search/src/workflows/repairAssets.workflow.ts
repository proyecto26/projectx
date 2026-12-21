import {
  ApplicationFailure,
  ChildWorkflowFailure,
  continueAsNew,
  executeChild,
  isCancellation,
  log,
  proxyActivities,
} from "@temporalio/workflow";
import type { ActivitiesService } from "../app/activities/activities.service";
import { ingestAsset } from "./ingestAsset.workflow";

const { repairPage } = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "60s",
  retry: { maximumAttempts: 3 },
});

export async function repairAssets({
  profileId,
  afterId = 0,
}: {
  profileId: number;
  afterId?: number;
}): Promise<void> {
  if (
    !Number.isInteger(profileId) ||
    profileId < 1 ||
    profileId > 2147483647 ||
    !Number.isInteger(afterId) ||
    afterId < 0 ||
    afterId > 2147483647
  )
    throw ApplicationFailure.nonRetryable(
      "Invalid repair cursor or profile",
      "InvalidRepair",
    );
  const { items, next } = await repairPage(profileId, afterId);
  // Wait for each group so a backlog cannot flood the bulk queue.
  for (let i = 0; i < items.length; i += 10) {
    await Promise.all(
      items.slice(i, i + 10).map(async (item) => {
        try {
          await executeChild(ingestAsset, {
            workflowId: `ingest-${item.assetId}`,
            args: [{ ...item, repairProfileId: profileId }],
          });
        } catch (error) {
          if (error instanceof ChildWorkflowFailure && !isCancellation(error)) {
            log.warn("Repair child failed", { assetId: item.assetId });
            return;
          }
          // An active ingestion owns this ID. The next scan revisits any due work.
          if (
            !(
              error instanceof Error &&
              error.name === "WorkflowExecutionAlreadyStartedError"
            )
          )
            throw error;
        }
      }),
    );
  }
  if (next !== null)
    return continueAsNew<typeof repairAssets>({ profileId, afterId: next });
}
