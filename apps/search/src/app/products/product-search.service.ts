import { createHash } from "node:crypto";
import { HttpException, Inject, Injectable, Logger } from "@nestjs/common";
import {
  type ProductSearchHit,
  type SearchFilters,
  SearchRepositoryService,
  type SearchSession,
  SearchSessionService,
  sqlState,
} from "@projectx/db";
import {
  type ProductSearchErrorCode,
  type ProductSearchResponseDto,
  SEARCH_SUGGESTIONS_MAX,
  type SearchProductsDto,
} from "@projectx/models";

import { decodeCursor, encodeCursor } from "./cursor";

export const CURSOR_SECRET = Symbol("CURSOR_SECRET");

const PAGE_SIZE = 12;
/** The repository keeps the best 200 products of a search */
const MAX_RESULTS = 200;

/** A ranking and how it was computed */
type Ranking = SearchSession & {
  profileId: number | null;
  degraded: boolean;
  embedMs: number | null;
};

const searchError = (
  statusCode: number,
  code: ProductSearchErrorCode,
  message: string,
) => new HttpException({ statusCode, code, message }, statusCode);

const scoreOf = ({
  productId,
  score,
  similarity,
  lexicalScore,
  lexicalSource,
  vectorRank,
  lexicalRank,
}: ProductSearchHit) => ({
  productId,
  score,
  similarity,
  lexicalScore,
  lexicalSource,
  vectorRank,
  lexicalRank,
});

/** Stops the work of a request nobody waits for */
function checkClient(signal: AbortSignal) {
  if (signal.aborted) throw new HttpException("Client closed request", 499);
}

@Injectable()
export class ProductSearchService {
  private readonly logger = new Logger(ProductSearchService.name);

  constructor(
    @Inject(SearchRepositoryService)
    private readonly repository: SearchRepositoryService,
    @Inject(SearchSessionService)
    private readonly sessions: SearchSessionService,
    @Inject(CURSOR_SECRET) private readonly cursorSecret: string,
  ) {}

  async search(
    request: SearchProductsDto,
    signal: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    try {
      return request.cursor
        ? await this.nextPage(request, request.cursor, signal)
        : await this.firstPage(request, signal);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // The message of a database error can contain the query of the user
      this.logger.error(
        `Search failed: ${error instanceof Error ? error.name : "UnknownError"} ${sqlState(error) ?? ""}`,
      );
      throw searchError(503, "SEARCH_UNAVAILABLE", "Search is unavailable");
    }
  }

  private async firstPage(request: SearchProductsDto, signal: AbortSignal) {
    const { q, suggest } = request;
    if (!q) throw searchError(400, "INVALID_SEARCH", "q or cursor is required");
    const filters = {
      categories: request.categories ?? undefined,
      minPrice: request.minPrice ?? undefined,
      maxPrice: request.maxPrice ?? undefined,
    };
    if (
      filters.minPrice !== undefined &&
      filters.maxPrice !== undefined &&
      filters.minPrice > filters.maxPrice
    )
      throw searchError(400, "INVALID_SEARCH", "minPrice is above maxPrice");
    if (suggest && (request.limit ?? 0) > SEARCH_SUGGESTIONS_MAX)
      throw searchError(
        400,
        "INVALID_SEARCH",
        `limit is at most ${SEARCH_SUGGESTIONS_MAX} with suggest`,
      );
    const limit =
      request.limit ?? (suggest ? SEARCH_SUGGESTIONS_MAX : PAGE_SIZE);

    const started = performance.now();
    const ranking = await this.rank(q, filters);
    checkClient(signal);
    const page = await this.page(ranking, 0, limit);
    let cursor: string | null = null;
    // A session is only worth a write when there is a second page to serve
    if (!suggest && ranking.results.length > limit) {
      checkClient(signal);
      const sessionId = await this.sessions.create({
        ...ranking,
        queryHash: createHash("sha256")
          .update(JSON.stringify([q, filters]))
          .digest("hex"),
      });
      cursor = encodeCursor(this.cursorSecret, { sessionId, offset: limit });
    }
    return {
      ...page,
      cursor,
      degraded: ranking.degraded,
      timings: {
        embedMs: ranking.embedMs,
        queryMs: elapsed(started) - (ranking.embedMs ?? 0),
      },
    };
  }

  private async nextPage(
    request: SearchProductsDto,
    cursor: string,
    signal: AbortSignal,
  ) {
    const { q, categories, minPrice, maxPrice, suggest } = request;
    if ([q, categories, minPrice, maxPrice, suggest].some((v) => v != null))
      throw searchError(
        400,
        "INVALID_SEARCH",
        "A cursor already names its search: send only cursor and limit",
      );
    const position = decodeCursor(this.cursorSecret, cursor);
    if (!position)
      throw searchError(400, "INVALID_CURSOR", "The cursor is not valid");

    const started = performance.now();
    const session = await this.sessions.find(position.sessionId);
    checkClient(signal);
    if (!session)
      throw searchError(410, "SEARCH_EXPIRED", "The search has expired");
    const limit = request.limit ?? PAGE_SIZE;
    const page = await this.page(session, position.offset, limit);
    const offset = position.offset + limit;
    return {
      ...page,
      cursor:
        offset < session.results.length
          ? encodeCursor(this.cursorSecret, { ...position, offset })
          : null,
      degraded: false,
      timings: { embedMs: null, queryMs: elapsed(started) },
    };
  }

  /** Lexical only. The vector of the query joins here, without other changes. */
  private async rank(text: string, filters: SearchFilters): Promise<Ranking> {
    return {
      mode: "lexical",
      profileId: null,
      results: await this.repository.searchProducts({ text, ...filters }),
      partial: false,
      degraded: false,
      embedMs: null,
    };
  }

  /** A slice of a ranking with the current product rows */
  private async page(
    { mode, partial, results }: SearchSession,
    offset: number,
    limit: number,
  ) {
    const slice = results.slice(offset, offset + limit);
    const current = await this.sessions.currentProducts(slice);
    return {
      products: current.map(({ product }) => product),
      scores: current.map(({ hit }) => scoreOf(hit)),
      totalEstimate: results.length,
      totalIsCapped: results.length >= MAX_RESULTS,
      mode,
      partial,
      removedSinceSearch: slice.length - current.length,
    };
  }
}

const elapsed = (started: number) => Math.round(performance.now() - started);
