-- The request (req_…) or scheduled job run (job_…) behind each queued row, so the worker's log
-- lines carry the same id as the request that started the work. Nullable: older rows have none.

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "request_id" TEXT;
-- AlterTable
ALTER TABLE "provider_webhook_events" ADD COLUMN     "request_id" TEXT;
