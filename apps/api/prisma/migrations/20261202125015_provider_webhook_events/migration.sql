-- CreateEnum
CREATE TYPE "webhook_event_status" AS ENUM ('received', 'processed', 'dead');

-- CreateTable
CREATE TABLE "provider_webhook_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider" TEXT NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "tx_ref" TEXT,
    "raw_body" BYTEA NOT NULL,
    "status" "webhook_event_status" NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(6),
    "outcome" TEXT,
    "last_error" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "provider_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_webhook_events_status_available_at_idx" ON "provider_webhook_events"("status", "available_at");

-- CreateIndex
CREATE UNIQUE INDEX "provider_webhook_events_provider_provider_event_id_key" ON "provider_webhook_events"("provider", "provider_event_id");

-- Hand-written: Prisma's schema language cannot express CHECK constraints.
ALTER TABLE "provider_webhook_events" ADD CONSTRAINT "provider_webhook_events_attempts_non_negative" CHECK ("attempts" >= 0);
-- A finished row has a finish time, and only a finished row has one.
ALTER TABLE "provider_webhook_events" ADD CONSTRAINT "provider_webhook_events_processed_at_matches_status" CHECK (("status" = 'received') = ("processed_at" IS NULL));
