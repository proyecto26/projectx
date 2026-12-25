import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PrismaService } from "@projectx/db";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkEmbeddingWorker,
  registeredProfile,
} from "../src/app/indexing/profile";

const prisma = (ids: number[]) =>
  ({
    $transaction: (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $executeRawUnsafe: async () => 0,
        embeddingProfile: {
          findMany: async ({ where }: { where: { id?: number } }) =>
            ids
              .filter((id) => where.id === undefined || id === where.id)
              .map((id) => ({ id })),
        },
      }),
  }) as unknown as PrismaService;

describe("registeredProfile", () => {
  it("discovers the only profile and never guesses between several", async () => {
    await expect(registeredProfile(prisma([4]), undefined)).resolves.toBe(4);
    await expect(registeredProfile(prisma([4, 5]), 5)).resolves.toBe(5);
    await expect(
      registeredProfile(prisma([4, 5]), undefined),
    ).rejects.toMatchObject({ reason: "profile_ambiguous" });
    await expect(
      registeredProfile(prisma([]), undefined),
    ).rejects.toMatchObject({ reason: "profile_unavailable" });
    await expect(registeredProfile(prisma([4]), 5)).rejects.toMatchObject({
      reason: "profile_unavailable",
    });
  });
});

describe("checkEmbeddingWorker", () => {
  let server: Server | undefined;
  afterEach(() => server?.close());
  async function serve(status: number, body: string) {
    server = createServer((request, response) => {
      response.statusCode = request.url === "/health" ? status : 404;
      response.end(body);
    });
    await new Promise<void>((resolve) =>
      server?.listen(0, "127.0.0.1", resolve),
    );
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("accepts the running profile", async () => {
    const url = await serve(200, '{"status":"up","profileId":7}');
    await expect(checkEmbeddingWorker(url, 7)).resolves.toBeUndefined();
  });

  it.each([
    [200, '{"profileId":8}', "profile_mismatch"],
    [200, "null", "profile_mismatch"],
    [503, '{"status":"down","profileId":7}', "embedding_worker_unavailable"],
    [200, "<html>", "embedding_worker_unavailable"],
  ])("rejects %i %s as %s", async (status, body, reason) => {
    const url = await serve(status, body);
    await expect(checkEmbeddingWorker(url, 7)).rejects.toMatchObject({
      reason,
    });
  });
});
