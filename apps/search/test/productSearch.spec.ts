import type {
  ProductSearchHit,
  SearchRepositoryService,
  SearchSessionInput,
  SearchSessionService,
} from "@projectx/db";
import type { ProductDto } from "@projectx/models";
import { describe, expect, it, vi } from "vitest";
import { ProductSearchService } from "../src/app/products/product-search.service";
import {
  type QueryEmbedder,
  QueryEmbeddingError,
  UnreadableImageError,
} from "../src/app/products/query-embedder";
import { declaring, PNG } from "./images";

const ranked = (count: number): ProductSearchHit[] =>
  Array.from({ length: count }, (_, i) => ({
    productId: i + 1,
    score: 1 / (61 + i),
    vectorRank: null,
    lexicalRank: i + 1,
    similarity: null,
    lexicalScore: 0.5,
    lexicalSource: "fts",
    assetId: null,
    generation: null,
    storageKey: null,
  }));

const vector = { embedding: [1, 0], profileId: 4 };
const embedding = () => ({
  text: vi.fn(async () => vector),
  image: vi.fn(async () => vector),
  profileId: vi.fn(async () => 4),
});

function setup(
  results = ranked(30),
  removed: number[] = [],
  embedder?: ReturnType<typeof embedding>,
) {
  const stored = new Map<string, SearchSessionInput>();
  const repository = {
    searchProducts: vi.fn(async () => results),
    productEmbeddings: vi.fn(
      async (): Promise<{
        image: number[] | null;
        text: number[] | null;
      } | null> => ({ image: vector.embedding, text: [2] }),
    ),
  };
  const sessions = {
    create: vi.fn(async (session: SearchSessionInput) => {
      const id = `00000000-0000-4000-8000-${String(stored.size).padStart(12, "0")}`;
      stored.set(id, session);
      return id;
    }),
    find: vi.fn(async (id: string) => stored.get(id) ?? null),
    byPrice: vi.fn(
      async (hits: ProductSearchHit[], direction: "asc" | "desc") =>
        direction === "asc" ? [...hits].reverse() : hits,
    ),
    currentProducts: vi.fn(async (hits: ProductSearchHit[]) =>
      hits
        .filter((hit) => !removed.includes(hit.productId))
        .map((hit) => ({ hit, product: { id: hit.productId } as ProductDto })),
    ),
  };
  const service = new ProductSearchService(
    repository as unknown as SearchRepositoryService,
    sessions as unknown as SearchSessionService,
    "s".repeat(32),
    embedder as unknown as QueryEmbedder,
  );
  const live = new AbortController().signal;
  return {
    repository,
    sessions,
    stored,
    live,
    service,
    search: (
      request: Parameters<ProductSearchService["search"]>[0],
      signal = live,
    ) => service.search(request, signal),
  };
}

const failure = (status: number, code: string) => ({
  status,
  response: { statusCode: status, code },
});

describe("product search", () => {
  it("pages one ranking without searching again", async () => {
    const { search, repository, sessions } = setup();
    const seen: number[] = [];
    let page = await search({ q: "vase", limit: 12 });
    expect(page).toMatchObject({
      mode: "lexical",
      degraded: false,
      partial: false,
      totalEstimate: 30,
      totalIsCapped: false,
      removedSinceSearch: 0,
      timings: { embedMs: null },
    });
    for (;;) {
      expect(page.scores.map((s) => s.productId)).toEqual(
        page.products.map((p) => p.id),
      );
      seen.push(...page.products.map((p) => p.id));
      if (!page.cursor) break;
      page = await search({ cursor: page.cursor, limit: 10 });
    }
    expect(seen).toEqual(ranked(30).map((hit) => hit.productId));
    expect(repository.searchProducts).toHaveBeenCalledTimes(1);
    expect(sessions.create).toHaveBeenCalledTimes(1);
  });

  it("starts at the lowest price even if it was on the last page and preserves the original cursor", async () => {
    const { search, repository, sessions } = setup();
    const first = await search({ q: "blue", categories: ["Home"] });
    const cursor = first.cursor ?? "";
    const cheap = await search({ cursor, reorder: "asc" });
    expect(cheap.products.map((p) => p.id)).toEqual(
      ranked(30)
        .reverse()
        .slice(0, 12)
        .map((hit) => hit.productId),
    );
    expect(cheap.scores[0].productId).toBe(30);
    const next = await search({ cursor: cheap.cursor ?? "" });
    expect(next.products[0].id).toBe(18);
    expect((await search({ cursor })).products[0].id).toBe(13);
    expect(sessions.byPrice).toHaveBeenCalledTimes(1);
    expect(repository.searchProducts).toHaveBeenCalledTimes(1);
    await expect(search({ q: "blue", reorder: "asc" })).rejects.toMatchObject(
      failure(400, "INVALID_SEARCH"),
    );
  });

  it("returns public thumbnails only for surviving scored hits on each page", async () => {
    const key = (id: number) => `assets/${id}-1-${"b".repeat(64)}.webp`;
    const results = ranked(6).map((hit) => {
      const id = hit.productId;
      if (id === 6) return hit;
      return {
        ...hit,
        assetId: id,
        generation: 2,
        vectorRank: id,
        storageKey: id === 4 ? "staging/private" : key(id === 5 ? 6 : id),
      };
    });
    // Re-admission with identical bytes can keep a previous generation's key.
    const { search } = setup(results, [2], embedding());
    const first = await search({ q: "vase", limit: 2 });
    expect(first.scores).toEqual([
      expect.objectContaining({ productId: 1, thumbnailKey: key(1) }),
    ]);
    expect(first.removedSinceSearch).toBe(1);
    const next = await search({ cursor: first.cursor ?? "" });
    expect(next.scores.map((score) => score.thumbnailKey)).toEqual([
      key(3),
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("counts the products dropped from each page and keeps the total", async () => {
    const { search } = setup(ranked(15), [2, 13, 14, 15]);
    const first = await search({ q: "vase" });
    expect(first).toMatchObject({ removedSinceSearch: 1, totalEstimate: 15 });
    expect(first.products).toHaveLength(11);
    const second = await search({ cursor: first.cursor ?? "" });
    expect(second).toMatchObject({
      products: [],
      scores: [],
      removedSinceSearch: 3,
      totalEstimate: 15,
      cursor: null,
    });
  });

  it("stores nothing when the first page has every result", async () => {
    const { search, sessions } = setup(ranked(12));
    expect((await search({ q: "vase" })).cursor).toBeNull();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("suggests a few products without a session", async () => {
    const { search, sessions } = setup();
    const response = await search({ q: "vase", suggest: true });
    expect(response).toMatchObject({ cursor: null, totalEstimate: 30 });
    expect(response.products).toHaveLength(5);
    expect(sessions.create).not.toHaveBeenCalled();
    await expect(
      search({ q: "vase", suggest: true, limit: 6 }),
    ).rejects.toMatchObject(failure(400, "INVALID_SEARCH"));
  });

  it("stops before the next query when the client goes away", async () => {
    const { search, repository, sessions } = setup();
    const gone = new AbortController();
    repository.searchProducts.mockImplementation(async () => {
      gone.abort();
      return ranked(30);
    });
    await expect(search({ q: "vase" }, gone.signal)).rejects.toMatchObject({
      status: 499,
    });
    expect(sessions.currentProducts).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("stops paging when the client goes away", async () => {
    const { search, sessions, stored } = setup();
    const { cursor } = await search({ q: "vase" });
    if (!cursor) throw new Error("Expected a cursor");
    const gone = new AbortController();
    sessions.currentProducts.mockClear();
    sessions.find.mockImplementation(async (id) => {
      gone.abort();
      return stored.get(id) ?? null;
    });
    await expect(search({ cursor }, gone.signal)).rejects.toMatchObject({
      status: 499,
    });
    expect(sessions.currentProducts).not.toHaveBeenCalled();
  });

  it("rejects ambiguous and expired requests with a code", async () => {
    const { search, stored } = setup();
    const { cursor } = await search({ q: "vase" });
    if (!cursor) throw new Error("Expected a cursor");
    const invalid = failure(400, "INVALID_SEARCH");
    await expect(search({})).rejects.toMatchObject(invalid);
    await expect(
      search({ q: "vase", minPrice: 20, maxPrice: 10 }),
    ).rejects.toMatchObject(invalid);
    await expect(search({ q: "vase", cursor })).rejects.toMatchObject(invalid);
    await expect(search({ cursor: `${cursor}x` })).rejects.toMatchObject(
      failure(400, "INVALID_CURSOR"),
    );
    stored.clear();
    await expect(search({ cursor })).rejects.toMatchObject(
      failure(410, "SEARCH_EXPIRED"),
    );
  });

  it("answers 503 for a database failure without repeating its message", async () => {
    const { search, repository } = setup();
    repository.searchProducts.mockRejectedValue(new Error("near 'my query'"));
    const error = await search({ q: "vase" }).catch((e: unknown) => e);
    expect(error).toMatchObject(failure(503, "SEARCH_UNAVAILABLE"));
    expect(JSON.stringify(error)).not.toContain("my query");
  });
});

describe("semantic search", () => {
  it("fuses the vector of a text query and keeps suggestions lexical", async () => {
    const embedder = embedding();
    const { search, repository, stored } = setup(ranked(30), [], embedder);
    expect(await search({ q: "vase", categories: ["Home"] })).toMatchObject({
      mode: "hybrid",
      degraded: false,
      timings: { embedMs: expect.any(Number) },
    });
    // The threshold is on the cosine, inside the vector branch
    expect(repository.searchProducts).toHaveBeenLastCalledWith({
      text: "vase",
      vector,
      minSimilarity: 0.4,
      categories: ["Home"],
    });
    expect([...stored.values()]).toMatchObject([
      { mode: "hybrid", profileId: 4 },
    ]);

    expect(await search({ q: "vase", suggest: true })).toMatchObject({
      mode: "lexical",
      degraded: false,
      timings: { embedMs: null },
    });
    expect(embedder.text).toHaveBeenCalledTimes(1);
  });

  it("answers every page of a text query as degraded without its vector", async () => {
    const embedder = embedding();
    embedder.text.mockRejectedValue(new QueryEmbeddingError("timeout"));
    const { search, repository } = setup(ranked(30), [], embedder);
    const first = await search({ q: "vase" });
    expect(first).toMatchObject({ mode: "lexical", degraded: true });
    expect(repository.searchProducts).toHaveBeenLastCalledWith({
      text: "vase",
    });
    expect(await search({ cursor: first.cursor ?? "" })).toMatchObject({
      mode: "lexical",
      degraded: true,
    });
  });

  it("ranks by an image without keeping it", async () => {
    const embedder = embedding();
    const { service, live, search, stored } = setup(ranked(30), [], embedder);
    const first = await service.searchByImage(PNG, { maxPrice: 9 }, live);
    expect(first).toMatchObject({ mode: "vector", degraded: false });
    expect(embedder.image).toHaveBeenCalledWith(
      PNG,
      "image/png",
      live,
      undefined,
    );
    expect(JSON.stringify([...stored.values()])).not.toContain(
      PNG.toString("base64"),
    );
    expect(await search({ cursor: first.cursor ?? "" })).toMatchObject({
      mode: "vector",
      degraded: false,
    });
  });

  it("binds the ranking to both inputs without persisting them", async () => {
    const embedder = embedding();
    const { service, live, repository, stored } = setup(
      ranked(30),
      [],
      embedder,
    );
    for (const q of ["green ceramic", "red ceramic"]) {
      const first = await service.searchByImage(PNG, { q, maxPrice: 9 }, live);
      expect(first).toMatchObject({ mode: "hybrid", degraded: false });
      expect(embedder.image).toHaveBeenLastCalledWith(
        PNG,
        "image/png",
        live,
        q,
      );
      expect(repository.searchProducts).toHaveBeenLastCalledWith({
        text: q,
        vector,
        minSimilarity: 0.4,
        maxPrice: 9,
      });
    }
    expect(embedder.text).not.toHaveBeenCalled();
    const sessions = [...stored.values()];
    expect(new Set(sessions.map((s) => s.queryHash)).size).toBe(2);
    expect(JSON.stringify(sessions)).not.toContain("ceramic");
    expect(JSON.stringify(sessions)).not.toContain(PNG.toString("base64"));
  });

  it("doesn't fall back to text after a disconnect", async () => {
    const embedder = embedding();
    const { service, repository } = setup([], [], embedder);
    const gone = new AbortController();
    embedder.image.mockImplementationOnce(async () => {
      gone.abort();
      throw new QueryEmbeddingError("aborted");
    });
    await expect(
      service.searchByImage(PNG, { q: "vase" }, gone.signal),
    ).rejects.toMatchObject({ status: 499 });
    expect(repository.searchProducts).not.toHaveBeenCalled();
  });

  it("checks an image before its inference", async () => {
    const embedder = embedding();
    const { service, live } = setup([], [], embedder);
    for (const [image, status, code] of [
      [declaring(8000, 5001), 413, "IMAGE_TOO_LARGE"],
      [Buffer.from("<svg/>"), 415, "UNSUPPORTED_IMAGE"],
      [PNG.subarray(0, 20), 422, "INVALID_IMAGE"],
    ] as const)
      await expect(
        service.searchByImage(image, {}, live),
      ).rejects.toMatchObject(failure(status, code));
    await expect(
      service.searchByImage(PNG, { minPrice: 2, maxPrice: 1 }, live),
    ).rejects.toMatchObject(failure(400, "INVALID_SEARCH"));
    expect(embedder.image).not.toHaveBeenCalled();
  });

  it("has no lexical answer for an image", async () => {
    const embedder = embedding();
    const { service, live, repository } = setup([], [], embedder);
    embedder.image.mockRejectedValueOnce(new QueryEmbeddingError("busy"));
    await expect(service.searchByImage(PNG, {}, live)).rejects.toMatchObject(
      failure(503, "SEARCH_UNAVAILABLE"),
    );
    embedder.image.mockRejectedValueOnce(new UnreadableImageError());
    await expect(service.searchByImage(PNG, {}, live)).rejects.toMatchObject(
      failure(422, "INVALID_IMAGE"),
    );
    const gone = new AbortController();
    embedder.image.mockImplementationOnce(async () => {
      gone.abort();
      throw new QueryEmbeddingError("aborted");
    });
    await expect(
      service.searchByImage(PNG, {}, gone.signal),
    ).rejects.toMatchObject({ status: 499 });
    expect(repository.searchProducts).not.toHaveBeenCalled();
  });

  it("finds similar products without an inference", async () => {
    const embedder = embedding();
    const { service, live, repository } = setup(ranked(3), [], embedder);
    expect(await service.similar(7, { limit: 2 }, live)).toMatchObject({
      mode: "vector",
      timings: { embedMs: null },
    });
    expect(repository.searchProducts).toHaveBeenLastCalledWith({
      vector: { ...vector, textEmbedding: [2] },
      minSimilarity: 0.76,
      limit: 8,
      excludeProductId: 7,
    });
    expect(embedder.image).not.toHaveBeenCalled();

    for (const missing of [{ image: null }, { text: null }]) {
      repository.productEmbeddings.mockResolvedValueOnce({
        image: [1],
        text: [2],
        ...missing,
      });
      await expect(service.similar(7, {}, live)).rejects.toMatchObject(
        failure(409, "PRODUCT_NOT_INDEXED"),
      );
    }
    repository.productEmbeddings.mockResolvedValueOnce(null);
    const unknown = failure(404, "PRODUCT_NOT_FOUND");
    await expect(service.similar(7, {}, live)).rejects.toMatchObject(unknown);
    for (const id of [0, -1, 2 ** 31])
      await expect(service.similar(id, {}, live)).rejects.toMatchObject(
        unknown,
      );
  });
});
