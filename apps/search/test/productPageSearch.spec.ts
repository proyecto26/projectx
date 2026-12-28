import { afterEach, expect, it, vi } from "vitest";
import { OriginError } from "../src/app/activities/download-origin";
import { ProductPageSearchService } from "../src/app/products/product-page-search.service";
import { PNG } from "./images";

const request = { url: "https://shop.example.test/item", categories: ["Home"] };
const pending = () => new Promise<never>(() => {});

function setup() {
  const read = vi.fn().mockResolvedValue({ buffer: PNG });
  const searchByImage = vi.fn().mockImplementation(pending);
  const service = new ProductPageSearchService(read, {
    searchByImage,
  });
  return { read, searchByImage, service };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("bounds the whole search, even if ranking ignores cancellation", async () => {
  const timer = new AbortController();
  const deadline = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(timer.signal);
  const { read, searchByImage, service } = setup();
  const result = service.search(request, new AbortController().signal);
  await Promise.resolve();
  expect(deadline).toHaveBeenCalledExactlyOnceWith(45_000);
  const signal = read.mock.calls[0]?.[1];
  expect(searchByImage).toHaveBeenCalledWith(
    PNG,
    { categories: ["Home"] },
    signal,
  );
  timer.abort();
  await expect(result).rejects.toMatchObject({
    status: 503,
    response: { code: "SEARCH_UNAVAILABLE" },
  });
  expect(signal.aborted).toBe(true);
});

it("propagates cancellation to the reader and never starts ranking after a disconnect", async () => {
  const client = new AbortController();
  const { read, searchByImage, service } = setup();
  const result = service.search(request, client.signal);
  client.abort();
  await expect(result).rejects.toMatchObject({ status: 499 });
  expect(read.mock.calls[0]?.[1].aborted).toBe(true);
  expect(searchByImage).not.toHaveBeenCalled();
  await expect(service.search(request, client.signal)).rejects.toMatchObject({
    status: 499,
  });
  expect(read).toHaveBeenCalledTimes(1);
});

it("reports an origin timeout without exposing details or running inference", async () => {
  const { read, searchByImage, service } = setup();
  read.mockRejectedValue(new OriginError("fetch_timeout"));
  await expect(
    service.search(request, new AbortController().signal),
  ).rejects.toMatchObject({
    status: 503,
    response: { code: "SEARCH_UNAVAILABLE" },
  });
  expect(searchByImage).not.toHaveBeenCalled();
});
