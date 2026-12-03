import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type PaymentProvider,
  ProviderUnavailableError,
  SANDBOX_SIGNATURE_HEADER,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import { RefundsService } from '../src/refunds/refunds.service.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const OPERATIONS = 200;

/** Small, seedable PRNG (mulberry32): a failing run can be replayed with its seed. */
function prng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('Ledger invariants under random operations', () => {
  const seed = Number(process.env.BIRRRAIL_TEST_SEED ?? Math.floor(Math.random() * 2 ** 31));
  const random = prng(seed);
  const pick = <T>(items: readonly T[]): T | undefined =>
    items.length === 0 ? undefined : items[Math.floor(random() * items.length)];
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));

  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;
  let secret: string;
  const merchants: TestMerchant[] = [];
  const history: string[] = [];

  const paymentsIn = (statuses: string[]) =>
    prisma.payment.findMany({
      where: { merchantId: { in: merchants.map((m) => m.id) }, status: { in: statuses as never } },
      select: { id: true, merchantId: true, amountMinor: true },
      // A total order, so a seed replays the same picks even when timestamps tie.
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

  const keyOf = (merchantId: string) => merchants.find((m) => m.id === merchantId)?.key ?? '';

  const deliverWebhook = async (paymentId: string, status: 'succeeded' | 'failed') => {
    const { body, signature } = signSandboxWebhook(
      {
        id: `sbx_evt_${randomUUID()}`,
        type: status === 'failed' ? 'charge.failed' : 'charge.succeeded',
        created_at: new Date().toISOString(),
        data: { tx_ref: paymentId, status },
      },
      secret,
    );
    await request(baseUrl)
      .post('/v1/webhooks/sandbox')
      .set('Content-Type', 'application/json')
      .set(SANDBOX_SIGNATURE_HEADER, signature)
      .send(body)
      .expect(200);
    const worker = app.get(WebhookWorker);
    while ((await worker.runOnce()) > 0) {
      // drain
    }
  };

  const postRefund = (paymentId: string, merchantId: string, body: object, key = randomUUID()) =>
    request(baseUrl)
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('Authorization', `Bearer ${keyOf(merchantId)}`)
      .set('Idempotency-Key', key)
      .send(body);

  /** Each operation returns a short description for the failure report. */
  const operations: { weight: number; run: () => Promise<string> }[] = [
    {
      weight: 4,
      run: async () => {
        const merchant = pick(merchants);
        if (merchant === undefined) return 'skip';
        const amount = between(100, 100_000);
        await request(baseUrl)
          .post('/v1/payments')
          .set('Authorization', `Bearer ${merchant.key}`)
          .set('Idempotency-Key', randomUUID())
          .send({ amount_minor: amount })
          .expect(201);
        return `create ${amount}`;
      },
    },
    {
      weight: 4,
      run: async () => {
        const payment = pick(await paymentsIn(['pending']));
        if (payment === undefined) return 'pay: none pending';
        await prisma.sandboxCharge.update({
          where: { txRef: payment.id },
          data: { status: 'succeeded' },
        });
        await deliverWebhook(payment.id, 'succeeded');
        return `pay ${payment.id}`;
      },
    },
    {
      weight: 1,
      run: async () => {
        const payment = pick(await paymentsIn(['pending']));
        if (payment === undefined) return 'decline: none pending';
        await prisma.sandboxCharge.update({
          where: { txRef: payment.id },
          data: { status: 'failed' },
        });
        await deliverWebhook(payment.id, 'failed');
        return `decline ${payment.id}`;
      },
    },
    {
      weight: 1,
      run: async () => {
        const payment = pick(await paymentsIn(['pending']));
        if (payment === undefined) return 'expire: none pending';
        await app.get(PaymentsService).transition(payment.id, 'expired', 'random-test');
        return `expire ${payment.id}`;
      },
    },
    {
      weight: 2,
      run: async () => {
        // A provider redelivering a success: must change nothing.
        const payment = pick(await paymentsIn(['succeeded', 'refunded']));
        if (payment === undefined) return 'replay: none';
        await deliverWebhook(payment.id, 'succeeded');
        return `replay success ${payment.id}`;
      },
    },
    {
      weight: 3,
      run: async () => {
        const payment = pick(await paymentsIn(['succeeded', 'refunded']));
        if (payment === undefined) return 'refund: none';
        // Sometimes more than is left, on purpose: must be refused without side effects.
        const amount = between(1, Number(payment.amountMinor) + 1_000);
        const response = await postRefund(payment.id, payment.merchantId, { amount_minor: amount });
        return `refund ${amount} of ${payment.id} → ${response.status}`;
      },
    },
    {
      weight: 2,
      run: async () => {
        const payment = pick(await paymentsIn(['succeeded']));
        if (payment === undefined) return 'full refund: none';
        const response = await postRefund(payment.id, payment.merchantId, {});
        return `full refund ${payment.id} → ${response.status}`;
      },
    },
    {
      weight: 2,
      run: async () => {
        const payment = pick(await paymentsIn(['succeeded']));
        if (payment === undefined) return 'concurrent refunds: none';
        const amount = Math.max(1, Math.floor(Number(payment.amountMinor) / 3));
        const statuses = await Promise.all(
          Array.from({ length: 4 }, () =>
            postRefund(payment.id, payment.merchantId, { amount_minor: amount }).then(
              (r) => r.status,
            ),
          ),
        );
        return `4 concurrent refunds of ${amount} on ${payment.id} → ${statuses.join(',')}`;
      },
    },
    {
      weight: 1,
      run: async () => {
        const payment = pick(await paymentsIn(['succeeded']));
        if (payment === undefined) return 'retried refund: none';
        const key = randomUUID();
        const body = { amount_minor: 1 };
        const statuses = [
          (await postRefund(payment.id, payment.merchantId, body, key)).status,
          (await postRefund(payment.id, payment.merchantId, body, key)).status,
        ];
        return `retried refund on ${payment.id} → ${statuses.join(',')}`;
      },
    },
    {
      weight: 2,
      run: async () => {
        // The provider's answer is lost or slow: the refund stays pending for later.
        const payment = pick(await paymentsIn(['succeeded']));
        if (payment === undefined) return 'unknown refund: none';
        const spy = vi.spyOn(sandbox, 'refund');
        if (random() < 0.5) {
          spy.mockRejectedValueOnce(new ProviderUnavailableError('sandbox', 'random outage'));
        } else {
          spy.mockResolvedValueOnce({ kind: 'pending', providerRef: null });
        }
        const response = await postRefund(payment.id, payment.merchantId, {
          amount_minor: between(1, Number(payment.amountMinor)),
        });
        spy.mockRestore();
        return `refund with unknown outcome on ${payment.id} → ${response.status}`;
      },
    },
    {
      weight: 2,
      run: async () => {
        const pending = pick(
          await prisma.refund.findMany({
            where: { merchantId: { in: merchants.map((m) => m.id) }, status: 'pending' },
            select: { id: true },
          }),
        );
        if (pending === undefined) return 'settle: none pending';
        const to = random() < 0.7 ? 'succeeded' : 'failed';
        await app.get(RefundsService).settle(pending.id, to);
        return `settle refund ${pending.id} as ${to}`;
      },
    },
  ];

  const totalWeight = operations.reduce((sum, op) => sum + op.weight, 0);
  const nextOperation = () => {
    let roll = random() * totalWeight;
    for (const op of operations) {
      roll -= op.weight;
      if (roll < 0) return op;
    }
    return operations[0];
  };

  /** Every invariant, checked against the tables independently of the code that wrote them. */
  const checkInvariants = async (context: string) => {
    const unbalanced = await prisma.$queryRaw<{ posting_id: string }[]>`
      SELECT posting_id FROM ledger_entries GROUP BY posting_id HAVING SUM(amount_minor) <> 0`;
    expect(unbalanced, `${context}: an unbalanced posting`).toEqual([]);

    const total = await prisma.ledgerEntry.aggregate({ _sum: { amountMinor: true } });
    expect(total._sum.amountMinor ?? 0n, `${context}: the ledger does not sum to zero`).toBe(0n);

    for (const merchant of merchants) {
      const payments = await prisma.payment.findMany({
        where: { merchantId: merchant.id },
        select: {
          id: true,
          status: true,
          amountMinor: true,
          refunds: { select: { status: true, amountMinor: true } },
          ledgerEntries: {
            select: { amountMinor: true, postingKey: true, account: { select: { type: true } } },
          },
        },
      });
      let owed = 0n;
      for (const payment of payments) {
        const captured = payment.status === 'succeeded' || payment.status === 'refunded';
        const refunded = payment.refunds
          .filter((r) => r.status === 'succeeded')
          .reduce((sum, r) => sum + r.amountMinor, 0n);
        const reserved = payment.refunds
          .filter((r) => r.status !== 'failed')
          .reduce((sum, r) => sum + r.amountMinor, 0n);
        const where = `${context}: payment ${payment.id} (${payment.status})`;

        expect(reserved <= payment.amountMinor, `${where}: refunds exceed the payment`).toBe(true);
        if (captured) {
          expect(
            payment.status === 'refunded',
            `${where}: refunded must mean nothing is left`,
          ).toBe(refunded === payment.amountMinor);
        } else {
          expect(refunded, `${where}: refunds on a payment that never succeeded`).toBe(0n);
        }
        const captures = new Set(
          payment.ledgerEntries
            .filter((e) => e.postingKey.endsWith(':captured'))
            .map((e) => e.postingKey),
        );
        expect(captures.size, `${where}: capture postings`).toBe(captured ? 1 : 0);
        const payable = payment.ledgerEntries
          .filter((e) => e.account.type === 'merchant_payable')
          .reduce((sum, e) => sum + e.amountMinor, 0n);
        expect(payable, `${where}: ledger disagrees with payment and refunds`).toBe(
          captured ? -(payment.amountMinor - refunded) : 0n,
        );
        if (captured) owed += payment.amountMinor - refunded;
      }

      const balance = await prisma.ledgerEntry.aggregate({
        where: { account: { type: 'merchant_payable', merchantId: merchant.id } },
        _sum: { amountMinor: true },
      });
      expect(balance._sum.amountMinor ?? 0n, `${context}: merchant ${merchant.id} balance`).toBe(
        -owed,
      );
    }
  };

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
    secret = app.get<Env>(ENV).BIRRRAIL_SANDBOX_WEBHOOK_SECRET;
    merchants.push(await createMerchantWithKey(app, 'Invariants Merchant A'));
    merchants.push(await createMerchantWithKey(app, 'Invariants Merchant B'));
    const worker = app.get(WebhookWorker);
    while ((await worker.runOnce()) > 0) {
      // Events other files left behind are processed first.
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it(`stays balanced and agrees with payments and refunds after each of ${OPERATIONS} random operations (seed ${seed})`, async () => {
    for (let index = 1; index <= OPERATIONS; index += 1) {
      const operation = nextOperation();
      if (operation === undefined) throw new Error('no operations defined');
      const description = await operation.run();
      history.push(`${index}: ${description}`);
      await checkInvariants(
        `seed ${seed}, after op ${index} (${description}); last ops:\n${history.slice(-8).join('\n')}`,
      );
    }
    // The run must actually have exercised refunds, or it proves little.
    const refunds = await prisma.refund.groupBy({
      by: ['status'],
      where: { merchantId: { in: merchants.map((m) => m.id) } },
      _count: true,
    });
    expect(refunds.find((group) => group.status === 'succeeded')?._count ?? 0).toBeGreaterThan(0);
  }, 300_000);
});
