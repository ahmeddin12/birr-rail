import {
  type SandboxCharge,
  type SandboxRefund,
  type SandboxRefundOutcome,
  type SandboxStore,
  isSandboxBehavior,
} from '@birr-rail/provider-kit';
import { amountMinorFromDb } from '@birr-rail/shared';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** The Sandbox's records in Postgres, so the checkout page and the worker process share them. */
@Injectable()
export class SandboxChargesStore implements SandboxStore {
  constructor(private readonly prisma: PrismaService) {}

  async create(charge: Omit<SandboxCharge, 'status'>): Promise<void> {
    await this.prisma.sandboxCharge.create({
      data: {
        txRef: charge.txRef,
        amountMinor: BigInt(charge.amountMinor),
        behavior: charge.behavior,
        returnUrl: charge.returnUrl,
      },
    });
  }

  async find(txRef: string): Promise<SandboxCharge | null> {
    const row = await this.prisma.sandboxCharge.findUnique({ where: { txRef } });
    if (row === null) {
      return null;
    }
    if (!isSandboxBehavior(row.behavior)) {
      throw new Error(`Sandbox charge ${txRef} has an unknown behavior`);
    }
    return {
      txRef: row.txRef,
      amountMinor: amountMinorFromDb(row.amountMinor),
      status: row.status,
      behavior: row.behavior,
      returnUrl: row.returnUrl,
    };
  }

  /**
   * The customer finished on the checkout page. Only a pending charge can be settled, in one
   * conditional update, so a double-clicked Pay button settles it and sends its webhooks once.
   * Returns the settled charge, or null if it was not pending.
   */
  async settle(txRef: string, status: 'succeeded' | 'failed'): Promise<SandboxCharge | null> {
    const { count } = await this.prisma.sandboxCharge.updateMany({
      where: { txRef, status: 'pending' },
      data: { status, updatedAt: new Date() },
    });
    return count === 1 ? this.find(txRef) : null;
  }

  /**
   * The provider-side refund check. The charge's row lock makes concurrent refunds of one charge
   * take turns, so together they can never exceed it, and a repeated refund id is seen as such.
   */
  createRefund(refund: SandboxRefund): Promise<SandboxRefundOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const [charge] = await tx.$queryRaw<{ status: string; amount_minor: bigint }[]>`
        SELECT status, amount_minor FROM sandbox_charges WHERE tx_ref = ${refund.txRef} FOR UPDATE`;
      if ((await tx.sandboxRefund.findUnique({ where: { refundId: refund.refundId } })) !== null) {
        return 'duplicate';
      }
      if (charge?.status !== 'succeeded') {
        return 'not_refundable';
      }
      const { _sum } = await tx.sandboxRefund.aggregate({
        where: { txRef: refund.txRef },
        _sum: { amountMinor: true },
      });
      if ((_sum.amountMinor ?? 0n) + BigInt(refund.amountMinor) > charge.amount_minor) {
        return 'not_refundable';
      }
      await tx.sandboxRefund.create({
        data: {
          refundId: refund.refundId,
          txRef: refund.txRef,
          amountMinor: BigInt(refund.amountMinor),
        },
      });
      return 'created';
    });
  }

  async listCharges(from: Date, to: Date): Promise<SandboxCharge[]> {
    const rows = await this.prisma.sandboxCharge.findMany({
      where: { createdAt: { gte: from, lt: to } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.flatMap((row) =>
      isSandboxBehavior(row.behavior)
        ? [
            {
              txRef: row.txRef,
              amountMinor: amountMinorFromDb(row.amountMinor),
              status: row.status,
              behavior: row.behavior,
              returnUrl: row.returnUrl,
            },
          ]
        : [],
    );
  }

  async findRefund(refundId: string): Promise<SandboxRefund | null> {
    const row = await this.prisma.sandboxRefund.findUnique({ where: { refundId } });
    return row === null
      ? null
      : {
          refundId: row.refundId,
          txRef: row.txRef,
          amountMinor: amountMinorFromDb(row.amountMinor),
        };
  }
}
