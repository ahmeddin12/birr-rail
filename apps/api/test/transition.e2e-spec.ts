import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { type INestApplication, Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentStatus } from '../src/generated/prisma/enums.js';
import { PaymentsService, type TransitionResult } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { createMerchantWithKey, insertPayment } from './support/fixtures.js';

// The specification, written out independently of payment-state.ts on purpose.
const ALLOWED = new Set([
  'created->pending',
  'created->failed',
  'pending->succeeded',
  'pending->failed',
  'pending->expired',
  'succeeded->refunded',
]);
const STATUSES = Object.values(PaymentStatus);
const ALL_PAIRS = STATUSES.flatMap((from) => STATUSES.map((to) => [from, to] as const));
const ALLOWED_PAIRS = ALL_PAIRS.filter(([from, to]) => ALLOWED.has(`${from}->${to}`));
const SAME_STATUS_PAIRS = ALL_PAIRS.filter(([from, to]) => from === to);
const REFUSED_PAIRS = ALL_PAIRS.filter(
  ([from, to]) => from !== to && !ALLOWED.has(`${from}->${to}`),
);

type Applied = Extract<TransitionResult, { outcome: 'applied' }>;

describe('PaymentsService.transition against the real database', () => {
  let app: INestApplication<Server>;
  let payments: PaymentsService;
  let merchantId: string;

  /** What the database says, independent of what transition() returned. */
  const stored = (paymentId: string) =>
    app.get(PrismaService).payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        status: true,
        version: true,
        events: {
          select: { fromStatus: true, toStatus: true, version: true },
          orderBy: { version: 'asc' },
        },
        outboxEvents: { select: { type: true } },
      },
    });

  beforeAll(async () => {
    app = await bootApp();
    payments = app.get(PaymentsService);
    merchantId = (await createMerchantWithKey(app, 'Transition Test Merchant')).id;
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers all 36 status pairs: 6 allowed, 6 repeats, 24 refused', () => {
    expect([ALLOWED_PAIRS.length, SAME_STATUS_PAIRS.length, REFUSED_PAIRS.length]).toEqual([
      6, 6, 24,
    ]);
  });

  it.each(ALLOWED_PAIRS)(
    'applies %s -> %s, records one event and one outbox event',
    async (from, to) => {
      const payment = await insertPayment(app, merchantId, from);

      const result = await payments.transition(payment.id, to, 'test');

      // The row it returns is the row as stored: every column, so none can go missing.
      expect(result).toEqual({
        outcome: 'applied',
        from,
        to,
        version: 1,
        payment: await app
          .get(PrismaService)
          .payment.findUniqueOrThrow({ where: { id: payment.id } }),
      });
      expect(await stored(payment.id)).toEqual({
        status: to,
        version: 1,
        events: [{ fromStatus: from, toStatus: to, version: 1 }],
        outboxEvents: [{ type: `payment.${to}` }],
      });
    },
  );

  it.each(REFUSED_PAIRS)('ignores %s -> %s and changes nothing', async (from, to) => {
    const payment = await insertPayment(app, merchantId, from);

    const result = await payments.transition(payment.id, to, 'test');

    expect(result).toEqual({ outcome: 'ignored', current: from });
    expect(await stored(payment.id)).toEqual({
      status: from,
      version: 0,
      events: [],
      outboxEvents: [],
    });
  });

  it.each(SAME_STATUS_PAIRS)(
    'reports %s -> %s as unchanged, changes nothing and logs no warning',
    async (from, to) => {
      const warn = vi.spyOn(Logger.prototype, 'warn');
      const payment = await insertPayment(app, merchantId, from);

      const result = await payments.transition(payment.id, to, 'test');

      expect(result).toEqual({ outcome: 'unchanged', current: from });
      expect(await stored(payment.id)).toEqual({
        status: from,
        version: 0,
        events: [],
        outboxEvents: [],
      });
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('logs every ignored change with the payment and both statuses', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const payment = await insertPayment(app, merchantId, 'expired');

    await payments.transition(payment.id, 'succeeded', 'webhook:test');

    expect(warn).toHaveBeenCalledWith(
      { paymentId: payment.id, from: 'expired', to: 'succeeded', reason: 'webhook:test' },
      'Ignored illegal payment status change',
    );
  });

  it('reports not_found for a payment that does not exist', async () => {
    expect(await payments.transition(randomUUID(), 'pending', 'test')).toEqual({
      outcome: 'not_found',
    });
  });

  // A webhook says "succeeded" while the expiry job says "expired", several times over.
  // Repeated 20 times because a race that is only sometimes lost still fails eventually.
  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    'round %i: of 10 concurrent transitions on one payment, exactly one wins',
    async () => {
      const payment = await insertPayment(app, merchantId, 'pending');
      const targets = Array.from({ length: 10 }, (_, index) =>
        index % 2 === 0 ? PaymentStatus.succeeded : PaymentStatus.expired,
      );

      const results = await Promise.all(
        targets.map((to) => payments.transition(payment.id, to, 'race')),
      );

      const applied = results.filter((result): result is Applied => result.outcome === 'applied');
      expect(applied).toHaveLength(1);
      // The losers that asked for the winner's status are repeats; the rest are illegal moves.
      const sameAsWinner = targets.filter((to) => to === applied[0]?.to).length - 1;
      expect(results.filter((result) => result.outcome === 'unchanged')).toHaveLength(sameAsWinner);
      expect(results.filter((result) => result.outcome === 'ignored')).toHaveLength(
        9 - sameAsWinner,
      );
      const after = await stored(payment.id);
      expect(after.status).toBe(applied[0]?.to);
      expect(after.version).toBe(1);
      expect(after.events).toHaveLength(1);
      expect(after.outboxEvents).toEqual([{ type: `payment.${applied[0]?.to ?? ''}` }]);
    },
  );

  // The outbox guarantee: the merchant's event exists exactly when the change it announces does.
  it('a rolled-back transaction leaves neither the status change nor its outbox event', async () => {
    const prisma = app.get(PrismaService);
    const payment = await insertPayment(app, merchantId, 'pending');

    await expect(
      prisma.$transaction(async (tx) => {
        const result = await payments.transitionWithin(tx, payment.id, 'succeeded', 'test');
        expect(result.outcome).toBe('applied');
        // Inside the transaction, both are there...
        expect(await tx.outboxEvent.count({ where: { paymentId: payment.id } })).toBe(1);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');

    // ...and after the rollback, neither is.
    expect(await stored(payment.id)).toEqual({
      status: 'pending',
      version: 0,
      events: [],
      outboxEvents: [],
    });
  });

  it('puts the payment as it is after the change in the outbox event', async () => {
    const payment = await insertPayment(app, merchantId, 'pending');

    await payments.transition(payment.id, 'succeeded', 'test');

    const [event] = await app.get(PrismaService).outboxEvent.findMany({
      where: { paymentId: payment.id },
    });
    expect(event).toMatchObject({ merchantId, type: 'payment.succeeded', status: 'pending' });
    expect(event?.payload).toEqual({
      id: `evt_${event?.id ?? ''}`,
      object: 'event',
      type: 'payment.succeeded',
      created_at: expect.any(String) as string,
      data: {
        object: expect.objectContaining({
          id: payment.id,
          object: 'payment',
          status: 'succeeded',
          amount_minor: 45_050,
        }) as object,
      },
    });
  });
});
