# Infrastructure & Deployment

## Docker Environment

### Services
The root [Compose file](../../docker-compose.yml) runs the backend. Run the storefront separately on the host with `pnpm dev:web`.

| Services | Role |
| --- | --- |
| `auth`, `order`, `product`, `search` | HTTP APIs on ports 8081 through 8084 by default |
| `db` | PostgreSQL 17 with PostGIS and pgvector, built from [docker/postgres/Dockerfile](../../docker/postgres/Dockerfile) |
| `storage`, `storage-setup` | RustFS and the one-time bucket setup for public assets and private uploads |
| `temporal`, `temporal-ui`, `elasticsearch` | Workflow server, web UI and Temporal visibility |
| `temporal-admin-tools`, `temporal-create-namespace` | Initialize Temporal storage, namespace and search attributes, then exit |
| `builder` | Install dependencies, build workspace packages, migrate and seed the database, then exit |
| `model-fetch`, `embed-text`, `embed-image` | Fetch model files once and serve text and image embeddings on the internal network |
| `ngrok-order` | Optional tunnel for the Order API |

### Commands

```sh
docker compose up -d
docker compose ps -a
docker compose logs -f order
```

Run `docker compose up -d --build` after changing an image. For a host development setup, start [only the dependencies](../backend/README.md#prepare-a-local-database).

### Upgrading an existing checkout to pgvector and storage
The data volume is kept (same Postgres major), but three steps are needed:
1. Copy the `OBJECT STORAGE SETTINGS` block from `.env.example` into `.env`. Compose refuses to resolve any service without `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
2. `docker compose build db && docker compose up -d db storage storage-setup`
3. Apply the migrations: `docker compose up builder` (the migration owner), or `POSTGRES_HOST=localhost pnpm prisma:migrate` from the host. Restarting `db` only installs the extension binaries; the migration creates `pg_trgm` and `vector`.

The base image is amd64 only, so compose pins `platform: linux/amd64` (emulated on Apple Silicon).

## Deployment Scripts

### Temporal Setup
Located in `deployment/scripts/temporal/`:
1. `setup-postgres-es.sh`: Inits DB schema and ElasticSearch index.
2. `create-namespace.sh`: Creates default namespace.
3. `search-attributes.sh`: Registers custom Temporal search attributes (`OrderId`, `Email`, etc.).

### Storage Setup
`deployment/scripts/storage/setup-bucket.sh` runs in the `storage-setup` container (AWS CLI). It only uses the S3 API, so it works against any S3-compatible store, and it is safe to run again.

### Configuration
- **Dynamic Config**: `deployment/config/dynamicconfig/development.yaml` controls Temporal server limits.
- **Environment**: `.env` file at root drives all service config.

## Best Practices
- **Persistence**: Database volumes are persistent. Use `docker compose down` to keep local data. Adding `-v` deletes the volumes.
- **Health Checks**: Compose waits for healthy dependencies where configured. A setup job should exit with code 0.
- **Restart Policy**: `on-failure` or `unless-stopped` recommended for stability.

## Visitor limits

Keep the product service limit enabled in production. Before setting `PRODUCT_RATE_LIMIT=false`, verify an upstream limit on every public route to the service, including the storefront, with two independent client addresses. The mobile QA stack has its own private gateway and separate settings.

Auth and order key their limits on the connecting address by default. Behind a private gateway, configure each service's `TRUSTED_VISITOR_PROXIES` with a comma-separated list of its immediate proxy IPs or private DNS names. The gateway must overwrite `X-ProjectX-Visitor` with a single verified client IP on every request. Set `FORWARD_GATEWAY_VISITOR=true` on web only if requests cannot bypass that gateway. A public web server must leave it unset. See [mobile QA](../../deployment/staging/MOBILE.md) for the two paths to order and the test procedure.
