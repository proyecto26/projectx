import type { PrismaService } from "@projectx/db";
import type { S3StagingStore } from "@projectx/embeddings/ingestion";
import { describe, expect, it, vi } from "vitest";
import { ConfigurationError } from "../src/config";
import { searchActivities, searchConfig } from "../src/worker";

const env = {
  DATABASE_URL: "postgres://localhost/test",
  TEMPORAL_HOST: "localhost:7233",
  EMBED_IMAGE_URL: "http://embed-image:8086",
  SEARCH_ORIGIN_HOSTS: "huggingface.co",
  S3_BUCKET: "assets",
  S3_REGION: "us-east-1",
};
describe("search worker configuration", () => {
  it("needs origin hosts and discovers the profile", () => {
    const config = searchConfig(env);
    expect(config.originHosts).toEqual(["huggingface.co"]);
    for (const SEARCH_ORIGIN_HOSTS of [undefined, "", " , "])
      expect(() => searchConfig({ ...env, SEARCH_ORIGIN_HOSTS })).toThrow(
        "Missing SEARCH_ORIGIN_HOSTS",
      );
    expect(config.profileId).toBeUndefined();
    // Compose passes an unset variable as an empty string
    expect(searchConfig({ ...env, SEARCH_PROFILE_ID: "" }).profileId).toBe(
      undefined,
    );
    expect(searchConfig({ ...env, SEARCH_PROFILE_ID: "7" }).profileId).toBe(7);
  });
  it.each([
    "-1",
    "0",
    "1.1",
    "2147483648",
  ])("rejects invalid profile %s", (id) => {
    expect(() => searchConfig({ ...env, SEARCH_PROFILE_ID: id })).toThrow(
      "SEARCH_PROFILE_ID",
    );
  });
  it.each([
    "",
    "embed-image",
  ])("needs the address of the image embedding service, not %j", (url) => {
    expect(() => searchConfig({ ...env, EMBED_IMAGE_URL: url })).toThrow(
      "EMBED_IMAGE_URL",
    );
  });
  it("connects to Temporal in plain text unless told otherwise", () => {
    expect(searchConfig(env).connection).toEqual({ address: "localhost:7233" });
    expect(
      searchConfig({ ...env, TEMPORAL_API_KEY: "key" }).connection,
    ).toEqual({ address: "localhost:7233", tls: true, apiKey: "key" });
    // Turns indexing off instead of stopping text search
    expect(() => searchConfig({ ...env, TEMPORAL_TLS: "yes" })).toThrow(
      ConfigurationError,
    );
  });
  it("rejects partial storage credentials", () => {
    expect(() => searchConfig({ ...env, S3_ACCESS_KEY_ID: "test" })).toThrow(
      "Incomplete S3",
    );
  });
});

describe("scans", () => {
  it("find nothing to dispatch while the embedding worker isn't the expected one", async () => {
    const query = vi.fn();
    const activities = searchActivities(
      { $queryRaw: query } as unknown as PrismaService,
      {} as S3StagingStore,
      7,
      [],
      () => Promise.reject(new Error("other profile")),
    );
    await expect(activities.repairPage(7, 0)).rejects.toThrow("other profile");
    await expect(activities.openThumbnailWindow(false)).rejects.toThrow(
      "other profile",
    );
    expect(query).not.toHaveBeenCalled();
  });
});
