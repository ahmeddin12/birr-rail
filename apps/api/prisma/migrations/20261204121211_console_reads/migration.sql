-- DropIndex
DROP INDEX "outbox_events_merchant_id_created_at_idx";

-- DropIndex
DROP INDEX "payments_merchant_id_idx";

-- AlterTable
ALTER TABLE "outbox_events" ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "payments" ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "outbox_events_merchant_id_created_at_id_idx" ON "outbox_events"("merchant_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "outbox_events_payment_id_idx" ON "outbox_events"("payment_id");

-- CreateIndex
CREATE INDEX "payments_merchant_id_created_at_id_idx" ON "payments"("merchant_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "payments_merchant_id_merchant_reference_idx" ON "payments"("merchant_id", "merchant_reference");

-- CreateIndex
CREATE INDEX "provider_webhook_events_provider_tx_ref_idx" ON "provider_webhook_events"("provider", "tx_ref");

