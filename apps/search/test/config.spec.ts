import { describe, expect, it } from "vitest";
import { httpConfig } from "../src/config";

const env = {
  DATABASE_URL: "postgres://localhost/test",
  SEARCH_CURSOR_SECRET: "s".repeat(32),
};

describe("search HTTP configuration", () => {
  it("only needs the database and the cursor secret", () => {
    expect(httpConfig(env)).toMatchObject({ port: 8084, logLevel: "info" });
  });

  const urls = {
    EMBED_TEXT_URL: "http://embed-text:8085",
    EMBED_IMAGE_URL: "http://embed-image:8086",
  };

  it("keeps semantic search off unless it is asked for", () => {
    for (const SEARCH_SEMANTIC_ENABLED of [undefined, "", "false"])
      expect(
        httpConfig({ ...env, ...urls, SEARCH_SEMANTIC_ENABLED }).semantic,
      ).toBeNull();
    const enabled = { ...env, ...urls, SEARCH_SEMANTIC_ENABLED: "true" };
    expect(httpConfig(enabled).semantic).toEqual({
      embedTextUrl: urls.EMBED_TEXT_URL,
      embedImageUrl: urls.EMBED_IMAGE_URL,
      profileId: undefined,
    });
    for (const [invalid, message] of [
      [{ EMBED_TEXT_URL: "" }, "Missing EMBED_TEXT_URL"],
      [{ EMBED_IMAGE_URL: "embed-image" }, "Invalid EMBED_IMAGE_URL"],
      [{ SEARCH_PROFILE_ID: "x" }, "Invalid SEARCH_PROFILE_ID"],
      [{ SEARCH_SEMANTIC_ENABLED: "yes" }, "Invalid SEARCH_SEMANTIC_ENABLED"],
    ] as const)
      expect(() => httpConfig({ ...enabled, ...invalid })).toThrow(message);
  });

  it.each([
    [{ SEARCH_CURSOR_SECRET: "" }, "Missing SEARCH_CURSOR_SECRET"],
    [{ SEARCH_CURSOR_SECRET: "unused" }, "at least 32 characters"],
    [{ DATABASE_URL: undefined }, "Missing DATABASE_URL"],
    [{ SEARCH_PORT: "http" }, "Invalid SEARCH_PORT"],
  ])("rejects %j", (invalid, message) => {
    expect(() => httpConfig({ ...env, ...invalid })).toThrow(message);
  });
});
