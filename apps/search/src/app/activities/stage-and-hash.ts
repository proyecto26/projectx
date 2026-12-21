import type { Fence } from "@projectx/db";
import {
  BlobReadError,
  StagedImageError,
} from "@projectx/embeddings/ingestion";
import {
  ApplicationFailure,
  CancelledFailure,
  Context,
} from "@temporalio/activity";
import { createOriginDownloader, OriginError } from "./download-origin";
import { type PublicationDependencies, publishAsset } from "./publish-asset";

type StageOptions = Omit<PublicationDependencies, "download"> & {
  originHosts: readonly string[];
};

// Never serialize a provider exception, its cause, or an origin URL into history.
function publicationFailure(error: unknown) {
  if (error instanceof StagedImageError)
    return ApplicationFailure.nonRetryable("Invalid staged image", error.code);
  if (error instanceof OriginError || error instanceof BlobReadError) {
    const code = error instanceof OriginError ? error.code : error.kind;
    if (code === "origin_denied" || code === "too_large")
      return ApplicationFailure.nonRetryable("Image rejected", code);
    return ApplicationFailure.retryable("Image publication interrupted", code);
  }
  return ApplicationFailure.retryable(
    "Image publication interrupted",
    "publication_failed",
  );
}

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
    } catch (error) {
      if (signal.aborted) {
        if (context.cancellationDetails?.workerShutdown)
          throw ApplicationFailure.retryable(
            "The worker is shutting down",
            "WorkerShutdown",
          );
        throw new CancelledFailure("Image publication cancelled");
      }
      throw publicationFailure(error);
    } finally {
      clearInterval(heartbeat);
    }
  };
}
