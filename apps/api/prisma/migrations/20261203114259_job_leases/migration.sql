-- CreateTable
CREATE TABLE "job_leases" (
    "name" TEXT NOT NULL,
    "locked_until" TIMESTAMPTZ(6) NOT NULL,
    "last_started_at" TIMESTAMPTZ(6),
    "last_finished_at" TIMESTAMPTZ(6),
    "last_result" TEXT,

    CONSTRAINT "job_leases_pkey" PRIMARY KEY ("name")
);
