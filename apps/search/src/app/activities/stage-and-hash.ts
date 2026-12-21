import type { Fence } from "@projectx/db";
import {
  ApplicationFailure,
  CancelledFailure,
  Context,
} from "@temporalio/activity";
import { createOriginDownloader } from "./download-origin";
import { type PublicationDependencies, publishAsset } from "./publish-asset";

type StageOptions = Omit<PublicationDependencies, "download"> & {
  originHosts: readonly string[];
};

export function createStageAndHash({
  repository,
  store,
  profileId,
  originHosts,
}: StageOptions) {
  if (!Number.isSafeInteger(profileId) || profileId < 1)
    throw new Error("Missing embedding profile");
  const download = createOriginDownloader(originHosts);
  return async function stageAndHash(fence: Fence, dispatchId: string) {
    const context = Context.current();
    const signal = context.cancellationSignal;
    const heartbeat = setInterval(() => context.heartbeat(), 10000);
    try {
      context.heartbeat();
      return await publishAsset(
        { repository, store, profileId, download },
        fence,
        dispatchId,
        signal,
      );
    } catch {
      if (signal.aborted) {
        if (context.cancellationDetails?.workerShutdown)
          throw ApplicationFailure.retryable(
            "The worker is shutting down",
            "WorkerShutdown",
          );
        throw new CancelledFailure("Image publication cancelled");
      }
      throw ApplicationFailure.retryable(
        "Image publication interrupted",
        "publication_failed",
      );
    } finally {
      clearInterval(heartbeat);
    }
  };
}
