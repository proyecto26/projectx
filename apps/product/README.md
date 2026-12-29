# Product service

This NestJS service serves the public, read-only catalog over HTTP and MCP. It uses PostgreSQL through `@projectx/db`. The [availability rules](../../docs/architecture/README.md#product-service-port-8083) explain which products customers can buy.

## Run locally

Follow the [backend setup](../../docs/backend/README.md) through the database seed step. From the repository root, run `pnpm dev:product` and leave it running. `PRODUCT_PORT` defaults to 8083.

Use a second terminal to check the service and browse the catalog.

```sh
curl --fail http://localhost:8083/health
curl --fail 'http://localhost:8083/product?page=1&limit=5'
curl --fail http://localhost:8083/product/categories
```

Use an ID from the listing with `GET /product/:id`. The listing accepts `search`, `category`, `minPrice`, `maxPrice`, `page` and `limit`.

The [MCP setup](../../README.md#product-catalog-mcp-server-) covers Streamable HTTP at `/mcp` and the standalone stdio process.

## Build and test

```sh
pnpm build:product
pnpm --filter product test --runInBand
```
