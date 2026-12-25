import { randomUUID } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { S3StagingStore } from "../src/ingestion";

const key = `staging/${randomUUID()}`;
function setup() {
  const client = new S3Client({ region: "us-east-1" });
  const send = vi
    .spyOn(client, "send")
    .mockRejectedValue(new Error("Unexpected S3 call"));
  const store = new S3StagingStore({
    client,
    bucket: "test",
    region: "us-east-1",
    maxBytes: 1000,
  });
  return { store, send };
}
it("checks size, key boundaries and cancellation before sending", async () => {
  const { store, send } = setup();
  await expect(store.stage(new Uint8Array(1001))).rejects.toMatchObject({
    kind: "too_large",
  });
  for (const invalid of [
    "query/123",
    "assets/1",
    "staging/../assets/1",
    `${key}/extra`,
  ]) {
    await expect(store.inspect(invalid)).rejects.toThrow("Invalid staging");
    await expect(store.discard(invalid)).rejects.toThrow("Invalid staging");
  }
  const reason = new Error("cancelled");
  await expect(
    store.stage(new Uint8Array(1), AbortSignal.abort(reason)),
  ).rejects.toBe(reason);
  expect(send).not.toHaveBeenCalled();
});
it("does not publish without a version or to a different content key", async () => {
  const { store, send } = setup();
  const png = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const Body = {
    transformToWebStream: () => new Blob([new Uint8Array(png)]).stream(),
  };
  send
    .mockResolvedValueOnce({ Body })
    .mockResolvedValueOnce({ Body, ETag: '"v1"' });
  await expect(store.inspect(key)).rejects.toMatchObject({
    kind: "storage_unavailable",
  });
  const { object, copyTo } = await store.inspect(key);
  for (const bad of [
    key,
    `assets/1-1-${"0".repeat(64)}.png`,
    `assets/1-1-${object.sha256}.jpg`,
    `query/1-1-${object.sha256}.png`,
  ]) {
    await expect(copyTo(bad)).rejects.toThrow("Invalid publication");
  }
  expect(send).toHaveBeenCalledTimes(2);
});
it("pages through its own published objects and deletes nothing else", async () => {
  const { store, send } = setup();
  const LastModified = new Date("2026-12-01T00:00:00Z");
  const published = `assets/1-1-${"0".repeat(64)}.png`;
  const Contents = [
    { Key: published, LastModified },
    { Key: "assets/readme.txt", LastModified },
  ];
  send
    .mockResolvedValueOnce({ Contents, IsTruncated: true })
    .mockResolvedValueOnce({ IsTruncated: false })
    .mockResolvedValueOnce({});
  await expect(store.listPublished(null)).resolves.toEqual({
    objects: [{ key: published, modifiedAt: LastModified }],
    next: "assets/readme.txt",
  });
  await expect(store.listPublished("assets/readme.txt")).resolves.toEqual({
    objects: [],
    next: null,
  });
  expect(send.mock.calls[1]?.[0].input).toMatchObject({
    Prefix: "assets/",
    StartAfter: "assets/readme.txt",
  });
  for (const other of [key, "assets/readme.txt", "assets/"])
    await expect(store.deletePublished(other)).rejects.toThrow("Invalid");
  await store.deletePublished(published);
  expect(send).toHaveBeenCalledTimes(3);
});
