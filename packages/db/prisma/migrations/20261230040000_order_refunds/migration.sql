ALTER TYPE "PaymentStatus" ADD VALUE 'RefundFailed';

ALTER TABLE "order" ADD COLUMN "refund_request_id" UUID,
                    ADD COLUMN "refund_id" VARCHAR(100);

CREATE INDEX "ix_payment_provider_transaction" ON "payment" ("provider", "transaction_id");
