import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { LedgerAccountType } from '../generated/prisma/enums.js';

export type AccountRef =
  | { type: 'provider_clearing'; provider: string }
  | { type: 'merchant_payable'; merchantId: string };

export interface PostingLine {
  account: AccountRef;
  /** Signed santim: debit > 0, credit < 0. */
  amountMinor: bigint;
}

export interface Posting {
  /** What this records, e.g. "payment:<id>:captured". The same key can never post twice. */
  key: string;
  description: string;
  paymentId?: string;
  refundId?: string;
  lines: PostingLine[];
}

const CURRENCY = 'ETB';

export function accountCode(account: AccountRef): string {
  return account.type === 'provider_clearing'
    ? `provider_clearing:${account.provider}:${CURRENCY}`
    : `merchant_payable:${account.merchantId}:${CURRENCY}`;
}

/** Double-entry postings, written inside the caller's transaction. */
@Injectable()
export class LedgerService {
  /**
   * Writes one posting. Checked here so a bug fails loudly at the call site; the database
   * checks again at commit (deferred trigger) and refuses any UPDATE or DELETE afterwards.
   */
  async post(tx: Prisma.TransactionClient, posting: Posting): Promise<void> {
    if (posting.lines.length < 2) {
      throw new Error(`Posting ${posting.key} needs at least two lines`);
    }
    const total = posting.lines.reduce((sum, line) => sum + line.amountMinor, 0n);
    if (total !== 0n) {
      throw new Error(`Posting ${posting.key} does not balance: its lines sum to ${total}`);
    }

    const postingId = randomUUID();
    for (const line of posting.lines) {
      const accountId = await this.accountId(tx, line.account);
      await tx.ledgerEntry.create({
        data: {
          postingId,
          postingKey: posting.key,
          accountId,
          amountMinor: line.amountMinor,
          paymentId: posting.paymentId ?? null,
          refundId: posting.refundId ?? null,
          description: posting.description,
        },
      });
    }
  }

  /** Accounts are created on first use; ON CONFLICT makes concurrent first uses create one. */
  private async accountId(tx: Prisma.TransactionClient, account: AccountRef): Promise<string> {
    const code = accountCode(account);
    const type: LedgerAccountType = account.type;
    const merchantId = account.type === 'merchant_payable' ? account.merchantId : null;
    const provider = account.type === 'provider_clearing' ? account.provider : null;
    await tx.$executeRaw`
      INSERT INTO ledger_accounts (code, type, merchant_id, provider)
      VALUES (${code}, ${type}::ledger_account_type, ${merchantId}::uuid, ${provider})
      ON CONFLICT (code) DO NOTHING`;
    const { id } = await tx.ledgerAccount.findUniqueOrThrow({
      where: { code },
      select: { id: true },
    });
    return id;
  }
}

/** The posting for a payment that succeeded: the provider now holds money we owe the merchant. */
export function paymentCapturedPosting(payment: {
  id: string;
  merchantId: string;
  provider: string;
  amountMinor: bigint;
}): Posting {
  return {
    key: `payment:${payment.id}:captured`,
    description: 'Payment succeeded',
    paymentId: payment.id,
    lines: [
      {
        account: { type: 'provider_clearing', provider: payment.provider },
        amountMinor: payment.amountMinor,
      },
      {
        account: { type: 'merchant_payable', merchantId: payment.merchantId },
        amountMinor: -payment.amountMinor,
      },
    ],
  };
}

/** The posting for a refund that succeeded: the exact reverse of the capture, for its amount. */
export function refundSucceededPosting(refund: {
  id: string;
  paymentId: string;
  merchantId: string;
  amountMinor: bigint;
  provider: string;
}): Posting {
  return {
    key: `refund:${refund.id}:succeeded`,
    description: 'Refund succeeded',
    paymentId: refund.paymentId,
    refundId: refund.id,
    lines: [
      {
        account: { type: 'merchant_payable', merchantId: refund.merchantId },
        amountMinor: refund.amountMinor,
      },
      {
        account: { type: 'provider_clearing', provider: refund.provider },
        amountMinor: -refund.amountMinor,
      },
    ],
  };
}
