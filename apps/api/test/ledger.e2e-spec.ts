import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerService, accountCode } from '../src/ledger/ledger.service.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { createMerchantWithKey, insertPayment } from './support/fixtures.js';

describe('Ledger', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let payments: PaymentsService;
  let ledger: LedgerService;
  let merchantId: string;

  const entriesFor = (paymentId: string) =>
    prisma.ledgerEntry.findMany({
      where: { paymentId },
      select: {
        postingId: true,
        postingKey: true,
        amountMinor: true,
        account: { select: { code: true } },
      },
      orderBy: { amountMinor: 'desc' },
    });

  /** An account's balance: the sum of its entries. Nothing is stored that could drift from it. */
  const balanceOf = async (code: string) => {
    const result = await prisma.ledgerEntry.aggregate({
      where: { account: { code } },
      _sum: { amountMinor: true },
    });
    return result._sum.amountMinor ?? 0n;
  };

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    payments = app.get(PaymentsService);
    ledger = app.get(LedgerService);
    merchantId = (await createMerchantWithKey(app, 'Ledger Merchant')).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('postings from payments', () => {
    it('a succeeded payment debits provider clearing and credits the merchant, in one posting', async () => {
      const payment = await insertPayment(app, merchantId, 'pending', 'sandbox');

      await payments.transition(payment.id, 'succeeded', 'test');

      const entries = await entriesFor(payment.id);
      expect(entries).toEqual([
        {
          postingId: entries[0]?.postingId,
          postingKey: `payment:${payment.id}:captured`,
          amountMinor: 45_050n,
          account: { code: 'provider_clearing:sandbox:ETB' },
        },
        {
          postingId: entries[0]?.postingId,
          postingKey: `payment:${payment.id}:captured`,
          amountMinor: -45_050n,
          account: { code: accountCode({ type: 'merchant_payable', merchantId }) },
        },
      ]);
    });

    it.each(['failed', 'expired'] as const)('a payment that ends %s posts nothing', async (to) => {
      const payment = await insertPayment(app, merchantId, 'pending', 'sandbox');
      await payments.transition(payment.id, to, 'test');
      expect(await entriesFor(payment.id)).toEqual([]);
    });

    it('a rolled-back success leaves no ledger entries', async () => {
      const payment = await insertPayment(app, merchantId, 'pending', 'sandbox');

      await expect(
        prisma.$transaction(async (tx) => {
          await payments.transitionWithin(tx, payment.id, 'succeeded', 'test');
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');

      expect(await entriesFor(payment.id)).toEqual([]);
    });

    it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
      'round %i: 10 concurrent successes for one payment post once',
      async () => {
        const payment = await insertPayment(app, merchantId, 'pending', 'sandbox');

        await Promise.all(
          Array.from({ length: 10 }, () => payments.transition(payment.id, 'succeeded', 'race')),
        );

        expect(await entriesFor(payment.id)).toHaveLength(2);
      },
    );

    it('the first postings for a new merchant and provider, at once, create each account once', async () => {
      const newMerchant = (await createMerchantWithKey(app, 'Ledger New Merchant')).id;
      const provider = `fresh-${randomUUID()}`;
      const fresh = await Promise.all(
        Array.from({ length: 10 }, () => insertPayment(app, newMerchant, 'pending', provider)),
      );

      await Promise.all(
        fresh.map((payment) => payments.transition(payment.id, 'succeeded', 'race')),
      );

      expect(
        await prisma.ledgerAccount.count({
          where: {
            code: {
              in: [
                accountCode({ type: 'merchant_payable', merchantId: newMerchant }),
                accountCode({ type: 'provider_clearing', provider }),
              ],
            },
          },
        }),
      ).toBe(2);
      expect(
        await balanceOf(accountCode({ type: 'merchant_payable', merchantId: newMerchant })),
      ).toBe(-450_500n);
      expect(await balanceOf(accountCode({ type: 'provider_clearing', provider }))).toBe(450_500n);
    });
  });

  describe('rules the database enforces, whatever the code does', () => {
    /** A posting written straight to the tables, bypassing LedgerService's own checks. */
    const rawPosting = async (amounts: bigint[]) => {
      const postingId = randomUUID();
      const account = await prisma.ledgerAccount.findUniqueOrThrow({
        where: { code: 'provider_clearing:sandbox:ETB' },
      });
      await prisma.$transaction(async (tx) => {
        for (const [index, amountMinor] of amounts.entries()) {
          await tx.ledgerEntry.create({
            data: {
              postingId,
              postingKey: `raw:${postingId}:${index}`,
              accountId: account.id,
              amountMinor,
              description: 'raw test posting',
            },
          });
        }
      });
      return postingId;
    };

    it('refuses an unbalanced posting when the transaction commits', async () => {
      await expect(rawPosting([100n, -99n])).rejects.toThrow(/does not balance/);
    });

    it('accepts a balanced one written the same way', async () => {
      const postingId = await rawPosting([100n, -60n, -40n]);
      expect(await prisma.ledgerEntry.count({ where: { postingId } })).toBe(3);
    });

    it('refuses to change an entry', async () => {
      const postingId = await rawPosting([500n, -500n]);
      await expect(
        prisma.$executeRaw`UPDATE ledger_entries SET amount_minor = 1 WHERE posting_id = ${postingId}::uuid`,
      ).rejects.toThrow(/append-only: UPDATE/);
    });

    it('refuses to delete an entry', async () => {
      const postingId = await rawPosting([500n, -500n]);
      await expect(
        prisma.$executeRaw`DELETE FROM ledger_entries WHERE posting_id = ${postingId}::uuid`,
      ).rejects.toThrow(/append-only: DELETE/);
      expect(await prisma.ledgerEntry.count({ where: { postingId } })).toBe(2);
    });

    it('refuses a zero line', async () => {
      await expect(rawPosting([0n, 0n])).rejects.toThrow(/ledger_entries_amount_not_zero/);
    });

    it('refuses the same posting twice', async () => {
      const payment = await insertPayment(app, merchantId, 'succeeded', 'sandbox');
      const posting = {
        key: `payment:${payment.id}:captured`,
        description: 'test',
        paymentId: payment.id,
        lines: [
          {
            account: { type: 'provider_clearing', provider: 'sandbox' } as const,
            amountMinor: 45_050n,
          },
          { account: { type: 'merchant_payable', merchantId } as const, amountMinor: -45_050n },
        ],
      };
      await prisma.$transaction((tx) => ledger.post(tx, posting));

      await expect(prisma.$transaction((tx) => ledger.post(tx, posting))).rejects.toMatchObject({
        code: 'P2002',
      });
      expect(await entriesFor(payment.id)).toHaveLength(2);
    });

    it('LedgerService refuses an unbalanced posting before touching the database', async () => {
      await expect(
        prisma.$transaction((tx) =>
          ledger.post(tx, {
            key: `bad:${randomUUID()}`,
            description: 'bad',
            lines: [
              { account: { type: 'provider_clearing', provider: 'sandbox' }, amountMinor: 1n },
              { account: { type: 'merchant_payable', merchantId }, amountMinor: -2n },
            ],
          }),
        ),
      ).rejects.toThrow(/does not balance: its lines sum to -1/);
    });

    it('the whole ledger sums to zero', async () => {
      const total = await prisma.ledgerEntry.aggregate({ _sum: { amountMinor: true } });
      expect(total._sum.amountMinor ?? 0n).toBe(0n);
    });
  });
});
