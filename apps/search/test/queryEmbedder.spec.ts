import type { PrismaService } from "@projectx/db";
import { afterEach, describe, expect, it } from "vitest";
import {
  QueryEmbedder,
  QueryEmbeddingError,
  UnreadableImageError,
} from "../src/app/products/query-embedder";
import { embeddingServer, towards } from "./embeddingServer";

const PROFILE = 4;
const live = new AbortController().signal;
let server: Awaited<ReturnType<typeof embeddingServer>> | undefined;
afterEach(() => server?.close());

async function setup(...args: Parameters<typeof embeddingServer>) {
  server = await embeddingServer(...args);
  const prisma = {
    $transaction: async () => [{ id: PROFILE }],
  } as unknown as PrismaService;
  return new QueryEmbedder(
    { embedTextUrl: server.url, embedImageUrl: server.url, profileId: PROFILE },
    prisma,
    { text: 500, image: 500 },
  );
}

describe("query embedder", () => {
  it("sends the text, and the image bytes as they are", async () => {
    const embedding = towards(1);
    const embedder = await setup(({ path }) => ({
      body:
        path === "/embed/text"
          ? { vectors: [embedding], profileId: PROFILE }
          : { vector: embedding, profileId: PROFILE },
    }));
    const expected = { embedding, profileId: PROFILE };
    expect(await embedder.text("red vase", live)).toEqual(expected);
    const bytes = Buffer.from([0xff, 0xd8, 0, 1, 2]);
    expect(await embedder.image(bytes, "image/jpeg", live)).toEqual(expected);
    const [text, image] = server?.calls ?? [];
    expect(JSON.parse(String(text?.body))).toEqual({ texts: ["red vase"] });
    const form = await new Response(new Uint8Array(image?.body ?? []), {
      headers: { "Content-Type": image?.type ?? "" },
    }).formData();
    const file = form.get("image") as File;
    expect(file.type).toBe("image/jpeg");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    // A kept connection breaks after an inference that blocked the service
    expect([text?.connection, image?.connection]).toEqual(["close", "close"]);
  });

  it.each([
    ["another profile", { vectors: [towards(1)], profileId: 5 }],
    ["no profile", { vectors: [towards(1)] }],
    ["a short vector", { vectors: [[1, 0]], profileId: PROFILE }],
    [
      "a broken vector",
      { vectors: [[...towards(1).slice(1), null]], profileId: PROFILE },
    ],
    ["no vector", { profileId: PROFILE }],
    ["no object", null],
  ])("rejects an answer with %s", async (_, body) => {
    const embedder = await setup(() => ({ body }));
    await expect(embedder.text("vase", live)).rejects.toBeInstanceOf(
      QueryEmbeddingError,
    );
  });

  it("tells an unreadable image from a busy service", async () => {
    let status = 422;
    const embedder = await setup(() => ({ status, body: {} }));
    const image = () => embedder.image(Buffer.from([1]), "image/png", live);
    await expect(image()).rejects.toBeInstanceOf(UnreadableImageError);
    for (status of [503, 504])
      await expect(image()).rejects.toThrow(`answered ${status}`);
  });

  it("gives up when the profile can't be read in time", async () => {
    server = await embeddingServer(() => ({
      body: { vectors: [towards(1)], profileId: PROFILE },
    }));
    const embedder = new QueryEmbedder(
      { embedTextUrl: server.url, embedImageUrl: server.url, profileId: 4 },
      { $transaction: () => new Promise(() => {}) } as unknown as PrismaService,
      { text: 100, image: 100 },
    );
    await expect(embedder.text("vase", live)).rejects.toThrow(
      "The profile took too long",
    );
  });

  it("gives up on timeout and on client cancellation", async () => {
    const embedder = await setup();
    await expect(embedder.text("secret", live)).rejects.toThrow(
      /failed: TimeoutError$/,
    );
    const gone = new AbortController();
    const waiting = embedder.image(Buffer.from([1]), "image/png", gone.signal);
    setTimeout(() => gone.abort(), 20);
    await expect(waiting).rejects.toThrow(/failed: AbortError$/);
    await expect.poll(() => server?.abandoned()).toBe(2);
  });

  it("reports connection refusal when the service is unavailable", async () => {
    // Use a fresh origin so a socket left by an abort cannot be reused.
    const embedder = await setup();
    server?.close();
    await expect(embedder.text("secret", live)).rejects.toThrow(
      /failed: ECONNREFUSED$/,
    );
  });
});
