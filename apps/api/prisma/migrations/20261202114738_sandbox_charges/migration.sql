-- CreateEnum
CREATE TYPE "sandbox_charge_status" AS ENUM ('pending', 'succeeded', 'failed');

-- CreateTable
CREATE TABLE "sandbox_charges" (
    "tx_ref" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "status" "sandbox_charge_status" NOT NULL DEFAULT 'pending',
    "behavior" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sandbox_charges_pkey" PRIMARY KEY ("tx_ref")
);

-- Hand-written: Prisma cannot express CHECK constraints.
ALTER TABLE "sandbox_charges" ADD CONSTRAINT "sandbox_charges_amount_minor_positive" CHECK ("amount_minor" > 0);
