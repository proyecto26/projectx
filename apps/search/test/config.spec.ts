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

  it.each([
    [{ SEARCH_CURSOR_SECRET: "" }, "Missing SEARCH_CURSOR_SECRET"],
    [{ SEARCH_CURSOR_SECRET: "unused" }, "at least 32 characters"],
    [{ DATABASE_URL: undefined }, "Missing DATABASE_URL"],
    [{ SEARCH_PORT: "http" }, "Invalid SEARCH_PORT"],
  ])("rejects %j", (invalid, message) => {
    expect(() => httpConfig({ ...env, ...invalid })).toThrow(message);
  });
});
