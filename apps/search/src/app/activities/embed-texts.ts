import type { SearchRepositoryService } from "@projectx/db";
import { cancellationSignal, heartbeat, log } from "@temporalio/activity";
import type { QueryEmbedder } from "../products/query-embedder";

const PAGE_SIZE = 100;
/** The deadline of embed-text. A shopper's query gives up much sooner. */
const TIMEOUT_MS = 5_000;

/**
 * Embeds the next products whose text is new or changed, and returns where to
 * go on. One text at a time, so a shopper's query waits for one at most. A
 * text that fails is left for the next scan and doesn't hold back the others.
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
    let failure: unknown;
    let failed = 0;
    for (const pending of page) {
      try {
        const { embedding } = await embedder.text(
          pending.text,
          signal,
          TIMEOUT_MS,
        );
        await repository.writeTextEmbedding(pending, profileId, embedding);
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
        failed++;
        log.warn("A product text wasn't embedded", {
          productId: pending.productId,
          errorType: error instanceof Error ? error.name : typeof error,
        });
      }
      heartbeat();
    }
    // Nothing worked, so it isn't about one text
    if (failed && failed === page.length) throw failure;
    return page.length < PAGE_SIZE ? null : (page.at(-1)?.productId ?? null);
  };
}
