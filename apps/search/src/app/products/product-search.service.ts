import { createHash } from "node:crypto";
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import {
  type ProductSearchHit,
  type SearchFilters,
  SearchRepositoryService,
  type SearchSession,
  SearchSessionService,
  sqlState,
} from "@projectx/db";
import {
  inspectImageHeader,
  StagedImageError,
} from "@projectx/embeddings/ingestion";
import {
  isSearchThumbnailKey,
  type ProductSearchErrorCode,
  type ProductSearchResponseDto,
  SEARCH_SUGGESTIONS_MAX,
  type SearchOptionsDto,
  type SearchProductsDto,
  type SearchQueryDto,
} from "@projectx/models";

import { IndexingNotReady } from "../indexing/profile";
import { decodeCursor, encodeCursor } from "./cursor";
import {
  QueryEmbedder,
  QueryEmbeddingError,
  type QueryVector,
  UnreadableImageError,
} from "./query-embedder";

export const CURSOR_SECRET = Symbol("CURSOR_SECRET");

const PAGE_SIZE = 12;
/** The repository keeps the best 200 products of a search */
const MAX_RESULTS = 200;
/** Least cosine similarity of a vector match. It never applies to the fused score. */
const MIN_SIMILARITY = 0.4;
// Calibrated against photos with and without a catalog item. See VISUAL_SEARCH.md.
const MIN_PHOTO_SIMILARITY = 0.71;
const STRONG_PHOTO_SIMILARITY = 0.9;
/**
 * Every product resembles every other one a little, so a list without words is
 * short, and one of similar products also has a floor for the mean likeness of
 * image and text (docs/ai/search/VISUAL_SEARCH.md, "Similar products").
 */
const MAX_LIKENESS_RESULTS = 8;
const MIN_PRODUCT_SIMILARITY = 0.76;
const MAX_PRODUCT_ID = 2147483647;

/** A ranking and how it was computed */
type Ranking = SearchSession & {
  profileId: number | null;
  degraded: boolean;
};

/** What to rank by. The vector and its profile always travel together. */
type Query = {
  text?: string;
  vector?: QueryVector & { textEmbedding?: number[] };
  minSimilarity?: number;
  degraded?: boolean;
  embedMs?: number;
};

const IMAGE_ERRORS: Record<
  StagedImageError["code"],
  [number, ProductSearchErrorCode, string]
> = {
  too_large: [413, "IMAGE_TOO_LARGE", "The image has too many pixels"],
  unsupported_image: [
    415,
    "UNSUPPORTED_IMAGE",
    "The image must be a still JPEG, PNG or WebP",
  ],
  decode_failed: [422, "INVALID_IMAGE", "The image can't be read"],
};

export const searchError = (
  statusCode: number,
  code: ProductSearchErrorCode,
  message: string,
) => new HttpException({ statusCode, code, message }, statusCode);

const scoreOf = ({
  productId,
  assetId,
  storageKey,
  score,
  similarity,
  lexicalScore,
  lexicalSource,
  vectorRank,
  lexicalRank,
}: ProductSearchHit) => ({
  productId,
  // currentProducts already checked the asset generation. An unchanged
  // publication can reuse the key of an earlier generation of this asset.
  ...(assetId !== null &&
    isSearchThumbnailKey(storageKey) &&
    storageKey.startsWith(`assets/${assetId}-`) && {
      thumbnailKey: storageKey,
    }),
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

const elapsed = (started: number) => Math.round(performance.now() - started);

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

/** Without the message, because a database error can contain the query */
const reasonOf = (error: unknown) =>
  error instanceof QueryEmbeddingError || error instanceof IndexingNotReady
    ? error.message
    : `${error instanceof Error ? error.name : "UnknownError"} ${sqlState(error) ?? ""}`;

export function filtersOf(options: SearchOptionsDto): SearchFilters {
  const filters = {
    categories: options.categories ?? undefined,
    minPrice: options.minPrice ?? undefined,
    maxPrice: options.maxPrice ?? undefined,
  };
  if (
    filters.minPrice !== undefined &&
    filters.maxPrice !== undefined &&
    filters.minPrice > filters.maxPrice
  )
    throw searchError(400, "INVALID_SEARCH", "minPrice is above maxPrice");
  return filters;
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
    /** Only with SEARCH_SEMANTIC_ENABLED */
    @Optional()
    @Inject(QueryEmbedder)
    private readonly embedder?: QueryEmbedder,
  ) {}

  search(
    request: SearchProductsDto,
    signal: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    return this.answer(
      () =>
        request.cursor
          ? this.nextPage(request, request.cursor, signal)
          : this.textSearch(request, signal),
      signal,
    );
  }

  /** The bytes only go to the embedding service. The session keeps a digest. */
  searchByImage(
    image: Buffer,
    options: SearchQueryDto,
    signal: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    return this.answer(async () => {
      const filters = filtersOf(options);
      const { contentType } = await inspectImageHeader(image);
      checkClient(signal);
      const started = performance.now();
      const text = options.q ?? undefined;
      let vector: QueryVector | undefined;
      try {
        vector = await this.semantic.image(image, contentType, signal, text);
      } catch (error) {
        checkClient(signal);
        if (!text || error instanceof UnreadableImageError) throw error;
        this.logger.warn(`Lexical search only: ${reasonOf(error)}`);
      }
      const page = await this.firstPage(
        {
          text,
          vector,
          minSimilarity: text ? MIN_SIMILARITY : MIN_PHOTO_SIMILARITY,
          degraded: !vector,
          embedMs: elapsed(started),
        },
        filters,
        [sha256(image), text],
        options.limit ?? PAGE_SIZE,
        signal,
      );
      // Only the first page describes confidence in the whole photo ranking.
      const best = page.scores[0]?.similarity;
      return !text && best != null && best < STRONG_PHOTO_SIMILARITY
        ? { ...page, suggestionsOnly: true }
        : page;
    }, signal);
  }

  /** Ranks by the stored vectors of a product, so no inference runs */
  similar(
    productId: number,
    options: SearchOptionsDto,
    signal: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    return this.answer(async () => {
      const filters = filtersOf(options);
      const profileId = await this.semantic.profileId();
      checkClient(signal);
      const product =
        productId > 0 && productId <= MAX_PRODUCT_ID
          ? await this.repository.productEmbeddings(productId, profileId)
          : null;
      if (!product)
        throw searchError(
          404,
          "PRODUCT_NOT_FOUND",
          "The product doesn't exist",
        );
      const { image, text } = product;
      if (!image || !text)
        throw searchError(
          409,
          "PRODUCT_NOT_INDEXED",
          "The product isn't indexed yet",
        );
      return this.firstPage(
        {
          vector: { embedding: image, textEmbedding: text, profileId },
          minSimilarity: MIN_PRODUCT_SIMILARITY,
        },
        { ...filters, excludeProductId: productId },
        `product:${productId}`,
        options.limit ?? PAGE_SIZE,
        signal,
      );
    }, signal);
  }

  private get semantic(): QueryEmbedder {
    if (!this.embedder) throw new Error("Semantic search is off");
    return this.embedder;
  }

  /** Every failure ends as an answer with a code, and without the query */
  private async answer(
    work: () => Promise<ProductSearchResponseDto>,
    signal: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      checkClient(signal);
      if (error instanceof StagedImageError)
        throw searchError(...IMAGE_ERRORS[error.code]);
      if (error instanceof UnreadableImageError)
        throw searchError(...IMAGE_ERRORS.decode_failed);
      this.logger.error(`Search failed: ${reasonOf(error)}`);
      throw searchError(503, "SEARCH_UNAVAILABLE", "Search is unavailable");
    }
  }

  private async textSearch(request: SearchProductsDto, signal: AbortSignal) {
    const { q, suggest } = request;
    if (request.reorder)
      throw searchError(400, "INVALID_SEARCH", "reorder requires a cursor");
    if (!q) throw searchError(400, "INVALID_SEARCH", "q or cursor is required");
    const filters = filtersOf(request);
    if (suggest && (request.limit ?? 0) > SEARCH_SUGGESTIONS_MAX)
      throw searchError(
        400,
        "INVALID_SEARCH",
        `limit is at most ${SEARCH_SUGGESTIONS_MAX} with suggest`,
      );
    const limit =
      request.limit ?? (suggest ? SEARCH_SUGGESTIONS_MAX : PAGE_SIZE);

    // Inference is too slow and too scarce for every keystroke
    const query = suggest ? { text: q } : await this.textQuery(q, signal);
    return this.firstPage(query, filters, q, limit, signal, !suggest);
  }

  /** Without its vector the search is lexical, which the answer reports */
  private async textQuery(text: string, signal: AbortSignal): Promise<Query> {
    if (!this.embedder) return { text };
    const started = performance.now();
    try {
      const vector = await this.embedder.text(text, signal);
      return { text, vector, embedMs: elapsed(started) };
    } catch (error) {
      checkClient(signal);
      this.logger.warn(`Lexical search only: ${reasonOf(error)}`);
      return { text, degraded: true, embedMs: elapsed(started) };
    }
  }

  private async firstPage(
    query: Query,
    filters: SearchFilters,
    /** Names the query in the hash of the session */
    identity: string | [string, string | undefined],
    limit: number,
    signal: AbortSignal,
    paged = true,
  ) {
    checkClient(signal);
    const started = performance.now();
    const ranking = await this.rank(query, filters);
    checkClient(signal);
    const page = await this.page(ranking, 0, limit);
    let cursor: string | null = null;
    // A session is only worth a write when there is a second page to serve
    if (paged && ranking.results.length > limit) {
      checkClient(signal);
      const sessionId = await this.sessions.create({
        ...ranking,
        queryHash: sha256(JSON.stringify([identity, filters])),
      });
      cursor = encodeCursor(this.cursorSecret, { sessionId, offset: limit });
    }
    return {
      ...page,
      cursor,
      degraded: ranking.degraded,
      timings: {
        embedMs: query.embedMs ?? null,
        queryMs: elapsed(started),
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
        "A cursor already names its search: send only cursor, limit and optional reorder",
      );
    let position = decodeCursor(this.cursorSecret, cursor);
    if (!position)
      throw searchError(400, "INVALID_CURSOR", "The cursor is not valid");

    const started = performance.now();
    let session = await this.sessions.find(position.sessionId);
    checkClient(signal);
    // Turning semantic search off also ends the lists it ranked
    if (!session || (session.mode !== "lexical" && !this.embedder))
      throw searchError(410, "SEARCH_EXPIRED", "The search has expired");
    const limit = request.limit ?? PAGE_SIZE;
    if (request.reorder) {
      // Keep the recommended view usable, including its original cursor.
      const results = await this.sessions.byPrice(
        session.results,
        request.reorder,
      );
      checkClient(signal);
      session = { ...session, results };
      const sessionId =
        results.length > limit
          ? await this.sessions.create(session)
          : position.sessionId;
      position = { sessionId, offset: 0 };
    }
    const page = await this.page(session, position.offset, limit);
    const offset = position.offset + limit;
    return {
      ...page,
      cursor:
        offset < session.results.length
          ? encodeCursor(this.cursorSecret, { ...position, offset })
          : null,
      // With semantic search on, only a degraded search stores a lexical ranking
      degraded: Boolean(this.embedder) && session.mode === "lexical",
      timings: { embedMs: null, queryMs: elapsed(started) },
    };
  }

  private async rank(
    { text, vector, minSimilarity = MIN_SIMILARITY, degraded = false }: Query,
    filters: SearchFilters,
  ): Promise<Ranking> {
    return {
      mode: !vector ? "lexical" : text ? "hybrid" : "vector",
      profileId: vector?.profileId ?? null,
      results: await this.repository.searchProducts({
        text,
        ...(vector && { vector, minSimilarity }),
        ...(!text && { limit: MAX_LIKENESS_RESULTS }),
        ...filters,
      }),
      partial: false,
      degraded,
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
      totalIsCapped:
        results.length >=
        (mode === "vector" ? MAX_LIKENESS_RESULTS : MAX_RESULTS),
      mode,
      partial,
      removedSinceSearch: slice.length - current.length,
    };
  }
}
