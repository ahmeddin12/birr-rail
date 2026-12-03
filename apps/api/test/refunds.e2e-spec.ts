import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { type PaymentProvider, ProviderUnavailableError } from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import type { RefundResponse } from '../src/refunds/refund.response.js';
import { RefundsService } from '../src/refunds/refunds.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);
const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;
const refundOf = (response: { body: unknown }) => response.body as RefundResponse;

describe('POST /v1/payments/:id/refunds', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;
  let merchant: TestMerchant;

  /** A succeeded sandbox payment: created through the API, paid at the Sandbox. */
  const paidPayment = async (amountMinor = 45_050): Promise<string> => {
    const created = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: amountMinor })
      .expect(201);
    const { id } = created.body as PaymentResponse;
    await prisma.sandboxCharge.update({ where: { txRef: id }, data: { status: 'succeeded' } });
    await app.get(PaymentsService).transition(id, 'succeeded', 'test');
    return id;
  };

  const refund = (
    paymentId: string,
    body: object = {},
    key: string | null = randomUUID(),
    apiKey = merchant.key,
  ) => {
    const call = request(baseUrl)
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('Authorization', `Bearer ${apiKey}`);
    return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
  };

  const paymentStatus = async (id: string) =>
    (await prisma.payment.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

  /** The payment's own ledger lines, per account type: what it still owes the merchant. */
  const ledgerOf = async (paymentId: string) => {
    const entries = await prisma.ledgerEntry.findMany({
      where: { paymentId },
      select: { amountMinor: true, account: { select: { type: true } } },
    });
    const sum = (type: string) =>
      entries
        .filter((entry) => entry.account.type === type)
        .reduce((total, entry) => total + entry.amountMinor, 0n);
    return { clearing: sum('provider_clearing'), payable: sum('merchant_payable') };
  };

  /**
   * Sorted, not in creation order: events written in one transaction share its now() as
   * created_at, so the database gives them no order of their own.
   */
  const outboxTypes = async (paymentId: string) =>
    (await prisma.outboxEvent.findMany({ where: { paymentId }, select: { type: true } }))
      .map((event) => event.type)
      .sort();

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
    merchant = await createMerchantWithKey(app, 'Refund Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('refunding', () => {
    it('refunds everything left when no amount is given, and the payment becomes refunded', async () => {
      const paymentId = await paidPayment(45_050);

      const response = await refund(paymentId, { reason: 'customer changed mind' }).expect(201);

      expect(refundOf(response)).toMatchObject({
        object: 'refund',
        payment_id: paymentId,
        status: 'succeeded',
        amount_minor: 45_050,
        currency: 'ETB',
        reason: 'customer changed mind',
        failure_code: null,
      });
      expect(await paymentStatus(paymentId)).toBe('refunded');
      // Captured and fully reversed: the payment owes the merchant nothing.
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 0n, payable: 0n });
      expect(await outboxTypes(paymentId)).toEqual([
        'payment.pending',
        'payment.refunded',
        'payment.succeeded',
        'refund.succeeded',
      ]);
    });

    it('refunds part of a payment; the payment stays succeeded until nothing is left', async () => {
      const paymentId = await paidPayment(45_050);

      await refund(paymentId, { amount_minor: 10_000 }).expect(201);
      expect(await paymentStatus(paymentId)).toBe('succeeded');
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 35_050n, payable: -35_050n });

      await refund(paymentId, { amount_minor: 35_050 }).expect(201);
      expect(await paymentStatus(paymentId)).toBe('refunded');
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 0n, payable: 0n });
    });

    it('refuses more than is left, says how much is left, and creates nothing', async () => {
      const paymentId = await paidPayment(45_050);
      await refund(paymentId, { amount_minor: 40_000 }).expect(201);

      const response = await refund(paymentId, { amount_minor: 5_051 }).expect(400);

      expect(errorOf(response)).toMatchObject({
        code: 'refund_exceeds_remaining',
        details: { remaining_minor: 5_050 },
      });
      expect(await prisma.refund.count({ where: { paymentId } })).toBe(1);
    });

    it.each(['pending', 'refunded'] as const)(
      'refuses a payment that is %s (409)',
      async (status) => {
        const created = await request(baseUrl)
          .post('/v1/payments')
          .set('Authorization', `Bearer ${merchant.key}`)
          .set('Idempotency-Key', randomUUID())
          .send({ amount_minor: 1_000 })
          .expect(201);
        const paymentId = (created.body as PaymentResponse).id;
        if (status === 'refunded') {
          await prisma.sandboxCharge.update({
            where: { txRef: paymentId },
            data: { status: 'succeeded' },
          });
          await app.get(PaymentsService).transition(paymentId, 'succeeded', 'test');
          await refund(paymentId).expect(201);
        }

        const response = await refund(paymentId).expect(409);

        expect(errorOf(response).code).toBe('payment_not_refundable');
      },
    );

    it("answers 404 for another merchant's payment or a malformed id, without using the key", async () => {
      const paymentId = await paidPayment();
      const other = await createMerchantWithKey(app, 'Refund Other Merchant');
      const key = randomUUID();

      expect(errorOf(await refund(paymentId, {}, key, other.key).expect(404)).code).toBe(
        'payment_not_found',
      );
      expect(errorOf(await refund('not-a-uuid').expect(404)).code).toBe('payment_not_found');
      expect(await prisma.idempotencyKey.count({ where: { key } })).toBe(0);
      expect(await prisma.refund.count({ where: { paymentId } })).toBe(0);
    });
  });

  describe('idempotency', () => {
    it('replays a retried refund instead of refunding twice', async () => {
      const paymentId = await paidPayment(45_050);
      const key = randomUUID();

      const first = await refund(paymentId, { amount_minor: 1_000 }, key).expect(201);
      const retry = await refund(paymentId, { amount_minor: 1_000 }, key).expect(201);

      expect(retry.body).toEqual(first.body);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(await prisma.refund.count({ where: { paymentId } })).toBe(1);
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 44_050n, payable: -44_050n });
    });

    it('replays a refusal too, so the answer to a key never changes', async () => {
      const paymentId = await paidPayment(1_000);
      const key = randomUUID();

      const first = await refund(paymentId, { amount_minor: 5_000 }, key).expect(400);
      const retry = await refund(paymentId, { amount_minor: 5_000 }, key).expect(400);

      expect(retry.body).toEqual(first.body);
      expect(retry.headers['idempotent-replayed']).toBe('true');
    });

    it('answers 422 for the same key with a different amount', async () => {
      const paymentId = await paidPayment();
      const key = randomUUID();
      await refund(paymentId, { amount_minor: 1_000 }, key).expect(201);

      expect(errorOf(await refund(paymentId, { amount_minor: 2_000 }, key).expect(422)).code).toBe(
        'idempotency_key_reused',
      );
    });
  });

  describe('provider outcomes', () => {
    it('marks the refund failed when the provider refuses, posts nothing, frees the amount', async () => {
      const paymentId = await paidPayment(45_050);
      vi.spyOn(sandbox, 'refund').mockResolvedValueOnce({
        kind: 'rejected',
        code: 'insufficient_balance',
        message: 'No balance',
      });

      const response = await refund(paymentId).expect(201);

      expect(refundOf(response)).toMatchObject({
        status: 'failed',
        failure_code: 'insufficient_balance',
      });
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 45_050n, payable: -45_050n });
      expect(await paymentStatus(paymentId)).toBe('succeeded');
      expect(await outboxTypes(paymentId)).toContain('refund.failed');
      await refund(paymentId).expect(201); // The full amount can still be refunded.
    });

    it('leaves the refund pending when the outcome is unknown, and keeps its amount reserved', async () => {
      const paymentId = await paidPayment(45_050);
      vi.spyOn(sandbox, 'refund').mockRejectedValueOnce(
        new ProviderUnavailableError('sandbox', 'simulated outage'),
      );

      const response = await refund(paymentId).expect(201);

      expect(refundOf(response).status).toBe('pending');
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 45_050n, payable: -45_050n });
      // The money may be on its way back, so nothing more can be refunded meanwhile.
      expect(errorOf(await refund(paymentId, { amount_minor: 1 }).expect(400)).code).toBe(
        'refund_exceeds_remaining',
      );
    });

    it('leaves the refund pending when the provider is still processing it', async () => {
      const paymentId = await paidPayment();
      vi.spyOn(sandbox, 'refund').mockResolvedValueOnce({ kind: 'pending', providerRef: null });

      expect(refundOf(await refund(paymentId).expect(201)).status).toBe('pending');
    });
  });

  describe('settle()', () => {
    it('applies a refund outcome once: a second settle changes nothing', async () => {
      const paymentId = await paidPayment(45_050);
      vi.spyOn(sandbox, 'refund').mockResolvedValueOnce({ kind: 'pending', providerRef: null });
      const pending = refundOf(await refund(paymentId).expect(201));
      const refunds = app.get(RefundsService);

      expect(await refunds.settle(pending.id, 'succeeded')).toBe('applied');
      expect(await refunds.settle(pending.id, 'succeeded')).toBe('unchanged');
      expect(await refunds.settle(pending.id, 'failed')).toBe('unchanged');

      expect(await ledgerOf(paymentId)).toEqual({ clearing: 0n, payable: 0n });
      expect(await paymentStatus(paymentId)).toBe('refunded');
    });
  });

  describe('concurrency', () => {
    // Ten refunds of 10,000 race for a payment of 45,050: at most four can fit.
    it.each(rounds)('round %i: 10 concurrent refunds never exceed the payment', async () => {
      const paymentId = await paidPayment(45_050);

      const responses = await Promise.all(
        Array.from({ length: 10 }, () => refund(paymentId, { amount_minor: 10_000 })),
      );

      const created = responses.filter((response) => response.status === 201);
      const refused = responses.filter((response) => response.status === 400);
      expect(created).toHaveLength(4);
      expect(refused).toHaveLength(6);
      expect(await ledgerOf(paymentId)).toEqual({ clearing: 5_050n, payable: -5_050n });
      expect(await paymentStatus(paymentId)).toBe('succeeded');
    });

    // Two pending refunds that together empty the payment, settled at the same moment: exactly
    // one of them must notice and move the payment to refunded.
    it.each(rounds)(
      'round %i: two refunds settling at once that empty the payment refund it once',
      async () => {
        const paymentId = await paidPayment(45_050);
        vi.spyOn(sandbox, 'refund').mockResolvedValue({ kind: 'pending', providerRef: null });
        const first = refundOf(await refund(paymentId, { amount_minor: 20_000 }).expect(201));
        const second = refundOf(await refund(paymentId, { amount_minor: 25_050 }).expect(201));
        const refunds = app.get(RefundsService);

        await Promise.all([
          refunds.settle(first.id, 'succeeded'),
          refunds.settle(second.id, 'succeeded'),
        ]);

        expect(await paymentStatus(paymentId)).toBe('refunded');
        expect(
          await prisma.paymentEvent.count({ where: { paymentId, toStatus: 'refunded' } }),
        ).toBe(1);
        expect(await ledgerOf(paymentId)).toEqual({ clearing: 0n, payable: 0n });
      },
    );
  });
});
