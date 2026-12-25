import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../src/app/products/cursor";

const secret = "s".repeat(32);
const position = {
  sessionId: "0b7f8f0e-6d0a-4a53-9a55-2f1b4d8c9e10",
  offset: 12,
};

describe("search cursor", () => {
  it("round trips a position", () => {
    expect(decodeCursor(secret, encodeCursor(secret, position))).toEqual(
      position,
    );
  });

  it("rejects anything this service didn't sign", () => {
    const cursor = encodeCursor(secret, position);
    const [id, , signature] = cursor.split(".");
    for (const forged of [
      `${id}.24.${signature}`,
      `${id}.12.${"A".repeat(43)}`,
      `${id}.12`,
      `${cursor}x`,
      "",
      "..",
    ])
      expect(decodeCursor(secret, forged)).toBeNull();
    expect(decodeCursor("t".repeat(32), cursor)).toBeNull();
  });
});
