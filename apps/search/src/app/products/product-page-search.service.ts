import { once } from "node:events";
import { HttpException, Inject, Injectable } from "@nestjs/common";
import {
  type ProductSearchResponseDto,
  SEARCH_PAGE_URL_MAX_BYTES,
  type SearchByPageDto,
  type SearchOptionsDto,
} from "@projectx/models";
import { OriginError } from "../activities/download-origin";
import type { createProductPageImageReader } from "./product-page-image";
import {
  filtersOf,
  ProductSearchService,
  searchError,
} from "./product-search.service";

export const PRODUCT_PAGE_READER = Symbol("PRODUCT_PAGE_READER");
export const PAGE_SEARCH_TIMEOUT_MS = 45_000;

export const invalidPage = () =>
  searchError(400, "INVALID_SEARCH", "Invalid product page search");
const unavailable = () =>
  searchError(503, "SEARCH_UNAVAILABLE", "Search is unavailable");
const unusable = () =>
  searchError(422, "PAGE_IMAGE_UNAVAILABLE", "No usable product image");

// Reject malformed input before WHATWG URL normalization can fix it up.
function checkUrl(value: string) {
  if (
    Buffer.byteLength(value) > SEARCH_PAGE_URL_MAX_BYTES ||
    !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) ||
    /[\s\\\p{Cc}]/u.test(value)
  )
    throw invalidPage();
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.port) throw invalidPage();
}

@Injectable()
export class ProductPageSearchService {
  constructor(
    @Inject(PRODUCT_PAGE_READER)
    private readonly read: ReturnType<typeof createProductPageImageReader>,
    @Inject(ProductSearchService)
    private readonly products: Pick<ProductSearchService, "searchByImage">,
  ) {}

  async search(
    { url, ...options }: SearchByPageDto,
    client: AbortSignal,
  ): Promise<ProductSearchResponseDto> {
    checkUrl(url);
    filtersOf(options); // Reject inconsistent prices before any outbound request.
    const signal = AbortSignal.any([
      client,
      AbortSignal.timeout(PAGE_SEARCH_TIMEOUT_MS),
    ]);
    try {
      signal.throwIfAborted();
      // Bound the response even if an in-flight database operation can't be interrupted.
      return await Promise.race([
        once(signal, "abort").then(() => {
          throw unavailable();
        }),
        this.rank(url, options, signal),
      ]);
    } catch (error) {
      if (client.aborted) throw new HttpException("Client closed request", 499);
      if (signal.aborted) throw unavailable();
      throw error;
    }
  }

  private async rank(
    url: string,
    options: SearchOptionsDto,
    signal: AbortSignal,
  ) {
    let image: Buffer;
    try {
      // Keep the selected URL and page metadata out of ranking, sessions and logs.
      image = (await this.read(url, signal)).buffer;
    } catch (error) {
      if (error instanceof OriginError && error.code === "fetch_timeout")
        throw unavailable();
      throw unusable();
    }
    signal.throwIfAborted();
    try {
      return await this.products.searchByImage(image, options, signal);
    } catch (error) {
      if (
        error instanceof HttpException &&
        [413, 415, 422].includes(error.getStatus())
      )
        throw unusable();
      throw unavailable();
    }
  }
}
