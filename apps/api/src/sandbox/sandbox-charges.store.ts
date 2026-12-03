import { type SandboxCharge, type SandboxStore, isSandboxBehavior } from '@birr-rail/provider-kit';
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
}
