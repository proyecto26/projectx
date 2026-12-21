import type { Fence, ItemOutcome } from "@projectx/db";
import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  proxyActivities,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type { ActivitiesService } from "../app/activities/activities.service";

type Batch = {
  items: Fence[];
  profileId: number;
  lane?: "interactive" | "bulk";
};
type EmbeddingWorker = {
  embedAssets(input: {
    items: Fence[];
    profileId: number;
    dispatchId: string;
  }): Promise<unknown>;
};

const { beginEmbedding, exhaustEmbedding, embeddingOutcomes } =
  proxyActivities<ActivitiesService>({
    startToCloseTimeout: "60s",
    retry: { maximumAttempts: 3 },
  });
const lanes = {
  bulk: { queueSeconds: 6 * 3600, runSeconds: 2 * 3600 },
  interactive: { queueSeconds: 300, runSeconds: 300 },
};
const maxSchedules = 5;

function positiveInt(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 2147483647;
}

export function currentDispatchId() {
  const { workflowId, runId } = workflowInfo();
  // Keep the complete run ID even when the caller chose a long workflow ID.
  return `${workflowId.slice(0, 89)}/${runId}/1`;
}

/** Embed one page of stored images. A new dispatch for an item failure belongs to repair. */
export async function runEmbeddingBatch(input: Batch): Promise<ItemOutcome[]> {
  return embedInDispatch(input, currentDispatchId(), () => false);
}

// Called directly by ingestion to retain its dispatch across publication and embedding.
export async function embedInDispatch(
  input: Batch,
  dispatchId: string,
  superseded: () => boolean,
): Promise<ItemOutcome[]> {
  const lane = input?.lane ?? "bulk";
  if (
    !Array.isArray(input?.items) ||
    !positiveInt(input.profileId) ||
    input.items.length < 1 ||
    input.items.length > 500 ||
    (lane !== "bulk" && lane !== "interactive") ||
    (lane === "interactive" && input.items.length !== 1) ||
    input.items.some(
      (item) =>
        !item || !positiveInt(item.assetId) || !positiveInt(item.generation),
    ) ||
    new Set(input.items.map((item) => item.assetId)).size !== input.items.length
  )
    throw ApplicationFailure.nonRetryable(
      "Invalid embedding batch",
      "InvalidInput",
    );

  const { profileId } = input;
  const items = input.items.map(({ assetId, generation }) => ({
    assetId,
    generation,
  }));
  const { queueSeconds, runSeconds } = lanes[lane];
  const { embedAssets } = proxyActivities<EmbeddingWorker>({
    taskQueue: `embeddings-${lane}`,
    scheduleToStartTimeout: queueSeconds * 1000,
    startToCloseTimeout: runSeconds * 1000,
    heartbeatTimeout: "60s",
    retry: { maximumAttempts: 1 },
  });

  let pending = items;
  for (let attempt = 1; ; attempt++) {
    try {
      if (superseded()) return [];
      pending = await beginEmbedding(
        pending,
        dispatchId,
        queueSeconds + runSeconds,
      );
      if (superseded()) return [];
      if (pending.length)
        await embedAssets({ items: pending, profileId, dispatchId });
      break;
    } catch (error) {
      if (
        CancellationScope.current().consideredCancelled ||
        !(error instanceof ActivityFailure)
      )
        throw error;
      if (superseded()) return [];
      const failure =
        error.cause instanceof ApplicationFailure ? error.cause : undefined;
      const mismatch = failure?.type === "ProfileMismatch";
      if (mismatch || failure?.nonRetryable || attempt === maxSchedules) {
        await exhaustEmbedding(
          pending,
          dispatchId,
          mismatch ? "profile_mismatch" : "dispatch_failed",
        );
        throw error;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  // Earlier attempts and overlapping workers may have finished items the last call skipped.
  if (superseded()) return [];
  return embeddingOutcomes(items, profileId);
}
