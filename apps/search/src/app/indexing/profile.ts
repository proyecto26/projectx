import { type PrismaService, searchTransaction } from "@projectx/db";

/** The service answers nothing during an inference, about 7 s with two cores */
const HEALTH_TIMEOUT_MS = 25_000;

/**
 * For every request to an embedding service. Once an inference stops blocking
 * it, the service closes its idle connections, also one with a request waiting.
 */
export const NEW_CONNECTION = { Connection: "close" };

/** `reason` is public in /health, the message goes to the log */
export class IndexingNotReady extends Error {
  constructor(
    readonly reason:
      | "profile_unavailable"
      | "profile_ambiguous"
      | "embedding_worker_unavailable"
      | "profile_mismatch",
    message: string,
  ) {
    super(message);
  }
}

/** The configured profile, or the registered one while there is only one */
export async function registeredProfile(
  prisma: PrismaService,
  configured: number | undefined,
) {
  // Bounded, because a shutdown waits for it
  const [profile, other] = await searchTransaction(prisma, (tx) =>
    tx.embeddingProfile.findMany({
      where: { id: configured },
      select: { id: true },
      take: 2,
    }),
  );
  if (other)
    throw new IndexingNotReady(
      "profile_ambiguous",
      "Several embedding profiles are registered, set SEARCH_PROFILE_ID",
    );
  if (!profile)
    throw new IndexingNotReady(
      "profile_unavailable",
      "The embedding profile isn't registered yet",
    );
  return profile.id;
}

/**
 * Asks the image embedding service which profile it runs. A registered row
 * doesn't prove it, and work dispatched to another profile ends as a terminal
 * failure.
 */
export async function checkEmbeddingWorker(
  url: string,
  profileId: number,
  signal?: AbortSignal,
): Promise<void> {
  const timeout = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  let running: unknown;
  try {
    const response = await fetch(new URL("/health", url), {
      headers: NEW_CONNECTION,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    running = ((await response.json()) as { profileId?: unknown } | null)
      ?.profileId;
  } catch (error) {
    throw new IndexingNotReady(
      "embedding_worker_unavailable",
      `The image embedding service isn't ready: ${String(error)}`,
    );
  }
  if (running !== profileId)
    throw new IndexingNotReady(
      "profile_mismatch",
      `The image embedding service runs profile ${String(running)}, not ${profileId}`,
    );
}
