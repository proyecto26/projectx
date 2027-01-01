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

Use an ID from the listing with `GET /product/:id`. Filter the listing by `search`, `category`, `minPrice` or `maxPrice`. Choose `sort=asc` or `sort=desc` to order every matching product by price before paging. Equal prices use ascending product ID. Without `sort`, the newest products come first.

`page` defaults to 1 and accepts integers from 1 to 100000. `limit` defaults to 12 and accepts integers from 1 to 48. Invalid values return HTTP 400.

The [MCP setup](../../README.md#product-catalog-mcp-server-) covers Streamable HTTP at `/mcp` and the standalone stdio process.

## Build and test

```sh
pnpm build:product
pnpm --filter product test --runInBand
```

## Manage the catalog

Sign in as a store administrator. The endpoints under `/product/admin/products` require a bearer token. The API checks membership on every request.

| Method and suffix | Result |
| --- | --- |
| GET | Search names, SKUs and categories with `search`. Filter by `status`. Pages start at 1 and contain up to 20 entries. |
| GET `/:id` | Load a product, including hidden entries. |
| POST | Create a product. The service assigns the SKU and creator. |
| PUT `/:id` | Replace the editable fields while preserving attribution, files and the SKU. |
| PATCH `/:id/status` | Change only `status`. |

POST and PUT accept `name`, `description`, `category`, `estimatedPrice` (USD with up to two decimal places), `status` and `imageUrl`. Set `imageUrl` to an empty string for no photo, or use a hosted HTTPS image on the configured `S3_PUBLIC_URL` origin, Hugging Face, Unsplash or GitHub's content host. HTTP works only when `S3_PUBLIC_URL` points to this computer, as in `.env.example`. Configure the same public bucket on Product and Web. The editor stores a URL. Image ingestion runs separately and still requires the source to be allowed by the search worker.

Only `Available` products appear in the public catalog. Use `Unavailable` to pause sales or `Discontinued` to retire a listing. Both preserve order history and the price paid. An edit marks the product as store-managed so refreshing the sample catalog leaves that product alone.
