# Database schema and upgrades

PostgreSQL stores the application data. The [Prisma schema](../../packages/db/prisma/schema.prisma) defines the models and maps their fields to SQL columns. The [migrations](../../packages/db/prisma/migrations) also maintain the search indexes and triggers.

## Core models

- A user owns products and orders. `UserRole` links users to roles. The Order admin guard looks for an active user with no deletion timestamp and a current `Admin` membership in `user_role` and `role`.
- A product has a unique SKU, an estimated price, a creator and a status. Only `Available` products can be purchased. The template has no stock counts. Stores that need inventory must add it.
- An order records its buyer, shipping address, charges and status. Its items keep the product ID, quantity and price at purchase. A payment records the provider, transaction ID, amount and payment status.
- Assets, embedding profiles, vectors, dispatch records and search sessions support [catalog search](../ai/search/VISUAL_SEARCH.md).

## Apply migrations

Follow the [local database setup](README.md#prepare-a-local-database). Run `pnpm prisma:migrate` from the repository root to apply pending migrations. Run `pnpm prisma:generate` to refresh the client. Keep previously applied migrations intact.

### Removing unused tables

Migration `20261229000000_remove_unused_tables` retires five tables, the optional manufacturer link on order items and the `ManufacturerStatus` type. The check and schema changes run in one transaction under exclusive table locks. Schedule a quiet window and stop writers before upgrading a customized installation.

On an empty set of retired tables with no order links, the migration runs without manual steps. Otherwise it names every populated table and any populated `order_item.manufacturer_id` link and rolls back its changes. Earlier migrations that succeeded remain applied. If a store still needs any of these records, **stop here** and adapt the schema or move them to their replacement first.

### Recover after a blocked upgrade

1. Keep writers stopped. Point the PostgreSQL client tools and Prisma at the same database. Use the standard PostgreSQL connection settings (`PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE` and a password file) for the commands below. Check both the database and schema against Prisma's reported target. The SQL below assumes ProjectX's default schema, `public`. If you customized it, replace `public` with that verified schema before continuing. PostgreSQL client tools do not accept Prisma's `schema` URL option.
2. Create a full backup outside the repository. It must include the order items so each manufacturer link can be recovered. Use a new private directory and a fresh, isolated restore database with the same extensions available.

```sh
psql -X -c 'SELECT current_database(), current_schema(), current_user'
umask 077
backup_dir=$(mktemp -d)
pg_dump --format=custom --file="$backup_dir/before-removal.dump"
pg_restore --list "$backup_dir/before-removal.dump"
createdb projectx_restore_check &&
  pg_restore --exit-on-error --dbname=projectx_restore_check "$backup_dir/before-removal.dump"
```

3. Stop on any error. Compare the restored rows with the source, including `order_item.id` and `manufacturer_id`. Store the verified dump in durable private storage. Only after verifying the backup and approving removal, connect to the **source** with `psql -X -v ON_ERROR_STOP=1` and clear the retired data in dependency order. This step deliberately removes the listed records. It preserves the order items, users, roles, memberships, products, orders and payments.

```sql
BEGIN;
SET LOCAL search_path TO public;
DELETE FROM role_permission;
DELETE FROM permission;
DELETE FROM review;
UPDATE order_item SET manufacturer_id = NULL WHERE manufacturer_id IS NOT NULL;
DELETE FROM manufacturer_price;
DELETE FROM manufacturer;
COMMIT;
```

4. Check Prisma's migration status. The first check returns a nonzero exit code for a failed attempt. Only if the named migration failed on the data check, mark that attempt rolled back. Then apply the migration again and verify the final status before restarting writers.

```sh
pnpm --filter @projectx/db exec prisma migrate status
pnpm --filter @projectx/db exec prisma migrate resolve --rolled-back 20261229000000_remove_unused_tables
pnpm prisma:migrate
pnpm --filter @projectx/db exec prisma migrate status
pnpm prisma:generate
```
