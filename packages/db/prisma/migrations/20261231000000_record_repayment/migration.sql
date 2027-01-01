SET lock_timeout = '5s';
ALTER TYPE "PaymentStatus" ADD VALUE 'Repaid';

ALTER TABLE "payment" ADD COLUMN "repaid_by" INTEGER,
                      ADD COLUMN "repaid_at" TIMESTAMP(3),
                      ADD CONSTRAINT "fk_payment_repaid_by" FOREIGN KEY ("repaid_by") REFERENCES "user"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
RESET lock_timeout;
