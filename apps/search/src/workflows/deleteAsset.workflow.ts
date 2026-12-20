import type { Fence } from "@projectx/db";
import { ApplicationFailure, proxyActivities } from "@temporalio/workflow";
import type { ActivitiesService } from "../app/activities/activities.service";

const { tombstoneAsset } = proxyActivities<ActivitiesService>({
  startToCloseTimeout: "60s",
  retry: { maximumAttempts: 3 },
});

function validId(value: number) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647;
}

/** A delayed request must never follow a restore into a new generation. */
export async function deleteAsset(fence: Fence) {
  if (!fence || !validId(fence.assetId) || !validId(fence.generation)) {
    throw ApplicationFailure.nonRetryable(
      "Invalid asset fence",
      "InvalidFence",
    );
  }
  return tombstoneAsset({
    assetId: fence.assetId,
    generation: fence.generation,
  });
}
