import type { Fence } from "@projectx/db";
import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  CancelledFailure,
  continueAsNew,
  defineSignal,
  proxyActivities,
  setHandler,
} from "@temporalio/workflow";
import type { ActivitiesService } from "../app/activities/activities.service";
import type { createStageAndHash } from "../app/activities/stage-and-hash";
import {
  currentDispatchId,
  embedInDispatch,
} from "./runEmbeddingBatch.workflow";

export const requestGeneration = defineSignal<[number]>("requestGeneration");

// The activity handles all bytes, storage keys and origin URLs locally.
export type Publication =
  | { kind: "stored"; generation: number; profileId: number }
  | { kind: "skipped" | "failed" };

const { beginEmbedding, beginRepair, exhaustEmbedding } =
  proxyActivities<ActivitiesService>({
    startToCloseTimeout: "60s",
    retry: { maximumAttempts: 3 },
  });
const { stageAndHash } = proxyActivities<{
  stageAndHash: ReturnType<typeof createStageAndHash>;
}>({
  startToCloseTimeout: "5m",
  heartbeatTimeout: "45s",
  scheduleToCloseTimeout: "15m",
  retry: { maximumAttempts: 3 },
});

function validId(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 2147483647;
}

/** Reconciliation starts ingest-<assetId> with the same fence and signal. */
export async function ingestAsset(
  input: Fence & {
    repairProfileId?: number;
    /** Background work waits in the bulk queue, behind interactive requests */
    lane?: "bulk";
  },
): Promise<void> {
  if (
    !validId(input?.assetId) ||
    !validId(input.generation) ||
    (input.repairProfileId !== undefined && !validId(input.repairProfileId))
  )
    throw ApplicationFailure.nonRetryable(
      "Invalid asset fence",
      "InvalidFence",
    );

  const { assetId } = input;
  let generation = input.generation;
  let requested = generation;
  // Synchronous handler. There is no pending signal work at continue-as-new.
  setHandler(requestGeneration, (n) => {
    if (validId(n)) requested = Math.max(requested, n);
  });
  const superseded = () => {
    // A completed activity and a cancellation can arrive in the same task.
    if (CancellationScope.current().consideredCancelled)
      throw new CancelledFailure("Asset ingestion cancelled");
    return requested > generation;
  };
  const next = () =>
    continueAsNew<typeof ingestAsset>({
      assetId,
      generation: requested,
      ...(input.lane && { lane: input.lane }),
    });
  if (superseded()) return next();

  const fence = { assetId, generation };
  const dispatchId = currentDispatchId();
  // The embedding loop owns exhaustion once publication hands off the work.
  let publishing = true;
  try {
    const included =
      input.repairProfileId !== undefined
        ? await beginRepair(fence, dispatchId, input.repairProfileId)
        : await beginEmbedding([fence], dispatchId, 900);
    if (superseded()) return next();
    if (!included.length) return;

    const publication = await stageAndHash(fence, dispatchId);
    if (publication.kind === "stored") {
      // Replacement can advance the generation during reservation. The next
      // beginEmbedding admits it with the same dispatch ID and a fresh budget.
      if (
        !validId(publication.generation) ||
        (publication.generation !== generation &&
          publication.generation !== generation + 1)
      )
        throw ApplicationFailure.nonRetryable(
          "Invalid publication generation",
          "InvalidPublication",
        );
      generation = publication.generation;
      if (superseded()) return next();
      publishing = false;
      await embedInDispatch(
        {
          items: [{ assetId, generation }],
          profileId: publication.profileId,
          lane:
            input.repairProfileId !== undefined
              ? "bulk"
              : (input.lane ?? "interactive"),
        },
        dispatchId,
        superseded,
      );
    }
  } catch (error) {
    if (
      CancellationScope.current().consideredCancelled ||
      !(error instanceof ActivityFailure)
    )
      throw error;
    if (superseded()) return next();
    if (publishing) {
      await exhaustEmbedding([fence], dispatchId, "dispatch_failed");
      if (superseded()) return next();
    }
    throw error;
  }
  if (superseded()) return next();
}
