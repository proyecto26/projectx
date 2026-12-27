import type { SearchRepositoryService } from "@projectx/db";
import { cancellationSignal, heartbeat } from "@temporalio/activity";
import type { QueryEmbedder } from "../products/query-embedder";

const PAGE_SIZE = 100;

/**
 * Embeds the next products whose text is new or changed, and returns where to
 * go on. One text at a time, so a shopper's query waits for one at most. Each
 * is saved at once, so a retry only repeats the one that failed.
 */
export function createEmbedTexts({
  repository,
  embedder,
}: {
  repository: Pick<
    SearchRepositoryService,
    "pendingTexts" | "writeTextEmbedding"
  >;
  /** Absent while semantic search is off */
  embedder?: Pick<QueryEmbedder, "text" | "profileId">;
}) {
  return async function embedTexts(afterId: number): Promise<number | null> {
    if (!embedder) return null;
    const signal = cancellationSignal();
    const profileId = await embedder.profileId();
    const page = await repository.pendingTexts(profileId, afterId, PAGE_SIZE);
    for (const pending of page) {
      const { embedding } = await embedder.text(pending.text, signal);
      await repository.writeTextEmbedding(pending, profileId, embedding);
      heartbeat();
    }
    return page.length < PAGE_SIZE ? null : (page.at(-1)?.productId ?? null);
  };
}
