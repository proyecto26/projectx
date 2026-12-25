import type { SearchRepositoryService } from "@projectx/db";
import type { S3StagingStore } from "@projectx/embeddings/ingestion";
import { cancellationSignal, heartbeat } from "@temporalio/activity";

/** Longer than any publication can take, so its key is committed by now */
const MIN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes the published objects of one page that no asset refers to. A
 * database error deletes nothing more, and a retry of the page is safe.
 */
export function createSweepPage({
  repository,
  store,
}: {
  repository: Pick<SearchRepositoryService, "unreferencedObjects">;
  store: Pick<S3StagingStore, "listPublished" | "deletePublished">;
}) {
  return async function sweepPage(after: string | null) {
    const signal = cancellationSignal();
    const { objects, next } = await store.listPublished(after, signal);
    const limit = Date.now() - MIN_AGE_MS;
    const old = objects
      .filter(({ modifiedAt }) => modifiedAt.getTime() < limit)
      .map(({ key }) => key);
    let deleted = 0;
    for (const key of await repository.unreferencedObjects(old)) {
      signal.throwIfAborted();
      // The page can take minutes, so read the reference again
      if ((await repository.unreferencedObjects([key])).length) {
        await store.deletePublished(key, signal);
        deleted++;
      }
      heartbeat();
    }
    return { next, deleted };
  };
}
