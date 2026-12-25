import { EMBEDDING_DIMS, type PrismaService } from "@projectx/db";

import type { SemanticConfig } from "../../config";
import { NEW_CONNECTION, registeredProfile } from "../indexing/profile";

/** A slow text query is worth less than a quick lexical answer */
export const TEXT_TIMEOUT_MS = 1_000;
/**
 * Longer than the 20 s deadline of the service, which starts once it reads the
 * request: it answers nothing during an inference, about 7 s with two cores.
 */
export const IMAGE_TIMEOUT_MS = 30_000;

/** Vectors of different profiles can't be compared */
export type QueryVector = { embedding: number[]; profileId: number };

/** `message` goes to the log, so it never contains the query */
export class QueryEmbeddingError extends Error {}

/** The model can't decode the image */
export class UnreadableImageError extends Error {}

/** Query vectors from the embedding services, in the profile of the catalog */
export class QueryEmbedder {
  constructor(
    private readonly config: SemanticConfig,
    private readonly prisma: PrismaService,
    private readonly timeouts = {
      text: TEXT_TIMEOUT_MS,
      image: IMAGE_TIMEOUT_MS,
    },
  ) {}

  profileId(): Promise<number> {
    return registeredProfile(this.prisma, this.config.profileId);
  }

  async text(text: string, signal: AbortSignal): Promise<QueryVector> {
    const { vectors, profileId } = await this.request(
      new URL("/embed/text", this.config.embedTextUrl),
      {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: [text] }),
      },
      this.timeouts.text,
      signal,
    );
    return this.check(Array.isArray(vectors) ? vectors[0] : null, profileId);
  }

  async image(
    bytes: Buffer,
    contentType: string,
    signal: AbortSignal,
  ): Promise<QueryVector> {
    const body = new FormData();
    body.append(
      "image",
      new Blob([new Uint8Array(bytes)], { type: contentType }),
      "image",
    );
    const { vector, profileId } = await this.request(
      new URL("/embed/image", this.config.embedImageUrl),
      { body },
      this.timeouts.image,
      signal,
    );
    return this.check(vector, profileId);
  }

  private async request(
    url: URL,
    init: { headers?: Record<string, string>; body: string | FormData },
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...init.headers, ...NEW_CONNECTION },
        method: "POST",
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 422) throw new UnreadableImageError();
        throw new QueryEmbeddingError(
          `${url.host} answered ${response.status}`,
        );
      }
      return Object(await response.json());
    } catch (error) {
      if (
        error instanceof QueryEmbeddingError ||
        error instanceof UnreadableImageError
      )
        throw error;
      // fetch reports a network failure as a TypeError with its cause
      const { name, cause } = Object(error);
      throw new QueryEmbeddingError(
        `${url.host} failed: ${cause?.code ?? name}`,
      );
    }
  }

  /** The profile is checked per answer, because a service can restart with another */
  private async check(
    embedding: unknown,
    profileId: unknown,
  ): Promise<QueryVector> {
    const expected = await this.profileId();
    if (profileId !== expected)
      throw new QueryEmbeddingError(
        `The embedding service runs profile ${String(profileId)}, not ${expected}`,
      );
    if (
      !Array.isArray(embedding) ||
      embedding.length !== EMBEDDING_DIMS ||
      !embedding.every(Number.isFinite)
    )
      throw new QueryEmbeddingError("The embedding service sent no vector");
    return { embedding, profileId: expected };
  }
}
