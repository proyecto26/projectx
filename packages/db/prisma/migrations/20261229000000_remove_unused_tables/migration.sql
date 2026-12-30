-- One statement keeps the guard and DDL atomic. An explicit BEGIN would
-- leave Prisma in an aborted transaction and hide the list of blockers.
DO $$
DECLARE
    blockers text;
BEGIN
    -- No inserts or new order links between the checks and the drops.
    LOCK TABLE "manufacturer", "manufacturer_price", "review", "permission",
        "role_permission", "order_item" IN ACCESS EXCLUSIVE MODE;

    blockers := concat_ws(', ',
        CASE WHEN EXISTS (SELECT FROM "manufacturer") THEN 'manufacturer' END,
        CASE WHEN EXISTS (SELECT FROM "manufacturer_price") THEN 'manufacturer_price' END,
        CASE WHEN EXISTS (SELECT FROM "review") THEN 'review' END,
        CASE WHEN EXISTS (SELECT FROM "permission") THEN 'permission' END,
        CASE WHEN EXISTS (SELECT FROM "role_permission") THEN 'role_permission' END,
        CASE WHEN EXISTS (SELECT FROM "order_item" WHERE "manufacturer_id" IS NOT NULL)
            THEN 'order_item.manufacturer_id' END
    );
    IF blockers <> '' THEN
        RAISE EXCEPTION 'Cannot remove unused tables. Data found in %', blockers
            USING HINT = 'Back up the data and follow docs/backend/DATABASE.md before retrying.';
    END IF;

    DROP TABLE "review", "manufacturer_price", "role_permission";
    ALTER TABLE "order_item" DROP COLUMN "manufacturer_id";
    DROP TABLE "manufacturer", "permission";
    DROP TYPE "ManufacturerStatus";
END $$;
