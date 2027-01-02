# Run the backend on the host

Use Node.js 24.9 or later in the 24.x line and the pnpm version in the root `package.json`. Run commands from the repository root. Follow the [initial setup](../../README.md) to install dependencies and configure the secrets in `.env`.

## Configure local addresses

The sample file uses Compose hostnames. When the applications run on your machine, update these entries in the root `.env`. Keep the port definitions above the entries that reference them.

```dotenv
POSTGRES_HOST=127.0.0.1
TEMPORAL_HOST=127.0.0.1:${TEMPORAL_PORT}
S3_ENDPOINT=http://127.0.0.1:${S3_PORT}
EMBED_TEXT_URL=http://127.0.0.1:${EMBED_TEXT_PORT}
EMBED_IMAGE_URL=http://127.0.0.1:${EMBED_IMAGE_PORT}
```

Keep the `DATABASE_URL` expression from `.env.example` so it picks up `POSTGRES_HOST`. Restore the container addresses before running the applications in Compose.

## Prepare a local database

Use a fresh development database. Start the [dependencies](../architecture/INFRASTRUCTURE.md#services) and wait for the storage and namespace setup jobs to finish successfully.

```sh
docker compose up -d db storage storage-setup temporal temporal-create-namespace temporal-ui
docker compose ps -a
pnpm build
pnpm prisma:migrate
pnpm prisma:seed
```

Run `pnpm prisma:generate` to regenerate the Prisma client after a schema change.

## Start the applications

`pnpm dev` starts Auth, Order, Product and Web together. Use the individual commands below in separate terminals when you only need part of the stack. Each reads the root `.env`.

| Command | Default address |
| --- | --- |
| `pnpm dev:auth` | http://localhost:8081/health |
| `pnpm dev:order` | http://localhost:8082/health |
| `pnpm dev:product` | http://localhost:8083/health |
| `pnpm dev:web` | http://localhost:3000/ |

Start search separately with `pnpm dev:search`. For semantic search, provision the [embedding models](../ai/search/EMBEDDINGS_SERVICE.md) and run `pnpm dev:embed-text` and `pnpm dev:embed-image` in separate terminals.

## Connect to Temporal Cloud

Auth, Order, Search, the image embedding service and the services you generate connect to Temporal in plain text by default. For Temporal Cloud, or any server with TLS, set these in `.env`:

```dotenv
TEMPORAL_HOST=us-east-1.aws.api.temporal.io:7233
TEMPORAL_NAMESPACE=my-namespace.a1b2c
TEMPORAL_API_KEY=your-api-key
```

An API key turns TLS on. For a server with TLS and no key, set `TEMPORAL_TLS=true`. The certificate must come from a public authority. For client certificates, set [`connectionOptions`](../../packages/workflows/README.md#temporal-cloud-and-tls) in the service.

Create the namespace and its search attributes `OrderId` (Int), `UserId` (Int) and `Email` (Text) before you start the services. Compose only creates them in its own server.

## Checks and debugging

Run `pnpm lint` to check the workspace, `pnpm lint:fix` to apply Biome fixes and `pnpm test` for the test suites.

When the APIs run in Compose, the [VS Code launch configurations](../../.vscode/launch.json) attach to Auth on 9229, Order on 9230 and Product on 9231.
