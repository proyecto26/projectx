-- Preserve store edits when the demo catalog is refreshed.
SET lock_timeout = '5s';
ALTER TABLE "product" ADD COLUMN "managed_by_store" BOOLEAN NOT NULL DEFAULT false;
RESET lock_timeout;
