import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebhookEventResponse } from '../src/outbox/webhook-event.response.js';
import type { CappedList } from '../src/pagination/capped-list.js';
import type {
  PaymentStatusChangeResponse,
  ProviderWebhookResponse,
} from '../src/payments/payment-activity.controller.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { RefundResponse } from '../src/refunds/refund.response.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const ROUTES = ['history', 'provider-webhooks', 'webhook-events', 'refunds'] as const;

describe('What happened to a payment', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let merchant: TestMerchant;
  let other: TestMerchant;
  let paymentId: string;
  let refundId: string;
  let webhookId: string;

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${merchant.key}`)
      .expect(200)
      .then((response) => response.body as unknown);

  const providerWebhook = (txRef: string, provider = 'sandbox') =>
    prisma.providerWebhookEvent.create({
      data: {
        provider,
        providerEventId: `activity-${randomUUID()}`,
        eventType: 'charge.succeeded',
        txRef,
        rawBody: new Uint8Array(
          Buffer.from(JSON.stringify({ email: 'abebe@example.com', phone: '0911223344' })),
        ),
        status: 'processed',
        outcome: 'applied',
        attempts: 1,
        processedAt: new Date(),
      },
    });

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Activity Merchant');
    other = await createMerchantWithKey(app, 'Activity Other Merchant');

    // Created and pending through the Sandbox, then paid, then partly refunded.
    const created = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050 })
      .expect(201);
    paymentId = (created.body as PaymentResponse).id;
    await prisma.sandboxCharge.update({
      where: { txRef: paymentId },
      data: { status: 'succeeded' },
    });
    await app.get(PaymentsService).transition(paymentId, 'succeeded', 'webhook:sandbox');
    const refund = await request(app.getHttpServer())
      .post(`/v1/payments/${paymentId}/refunds`)
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 10_000 })
      .expect(201);
    refundId = (refund.body as RefundResponse).id;

    webhookId = (await providerWebhook(paymentId)).id;
    await providerWebhook(randomUUID());
    await providerWebhook(paymentId, 'chapa');
  });

  afterAll(async () => {
    await app.close();
  });

  it('history: every status change in order, with why it happened', async () => {
    const history = (await get(
      `/v1/payments/${paymentId}/history`,
    )) as CappedList<PaymentStatusChangeResponse>;

    expect(history.data.map((change) => [change.from_status, change.to_status])).toEqual([
      ['created', 'pending'],
      ['pending', 'succeeded'],
    ]);
    expect(history.data[1]).toMatchObject({ reason: 'webhook:sandbox', version: 2 });
    expect(history.has_more).toBe(false);
  });

  it("provider-webhooks: the provider's webhooks naming this payment, without their bodies", async () => {
    const webhooks = (await get(
      `/v1/payments/${paymentId}/provider-webhooks`,
    )) as CappedList<ProviderWebhookResponse>;

    expect(webhooks.data.map((webhook) => webhook.id)).toEqual([webhookId]);
    expect(webhooks.data[0]).toMatchObject({
      object: 'provider_webhook',
      provider: 'sandbox',
      status: 'processed',
      outcome: 'applied',
    });
    const text = JSON.stringify(webhooks);
    expect(text).not.toContain('abebe@example.com');
    expect(text).not.toContain('0911223344');
  });

  it('webhook-events: what the merchant was sent, with the delivery attempts', async () => {
    const succeeded = await prisma.outboxEvent.findFirstOrThrow({
      where: { paymentId, type: 'payment.succeeded' },
    });
    await prisma.webhookDelivery.create({
      data: {
        outboxEventId: succeeded.id,
        attempt: 1,
        url: 'https://shop.example/hooks',
        statusCode: 500,
        error: 'HTTP 500',
        durationMs: 120,
      },
    });

    const events = (await get(
      `/v1/payments/${paymentId}/webhook-events`,
    )) as CappedList<WebhookEventResponse>;

    expect(events.data.map((event) => event.type).sort()).toEqual([
      'payment.pending',
      'payment.succeeded',
      'refund.succeeded',
    ]);
    const shown = events.data.find((event) => event.type === 'payment.succeeded');
    expect(shown).toMatchObject({ id: `evt_${succeeded.id}`, payment_id: paymentId });
    expect(shown?.deliveries).toEqual([
      expect.objectContaining({ attempt: 1, status_code: 500, error: 'HTTP 500' }),
    ]);
  });

  it('refunds: the refunds of this payment', async () => {
    const refunds = (await get(`/v1/payments/${paymentId}/refunds`)) as CappedList<RefundResponse>;

    expect(refunds.data).toEqual([
      expect.objectContaining({ id: refundId, amount_minor: 10_000, status: 'succeeded' }),
    ]);
  });

  it.each(ROUTES)(
    "%s: answers 404 for another merchant's payment, an unknown id or a malformed one",
    async (route) => {
      for (const [owner, id] of [
        [other, paymentId],
        [merchant, randomUUID()],
        [merchant, 'not-a-uuid'],
      ] as const) {
        const response = await request(app.getHttpServer())
          .get(`/v1/payments/${id}/${route}`)
          .set('Authorization', `Bearer ${owner.key}`)
          .expect(404);
        expect(response.body).toMatchObject({ error: { code: 'payment_not_found' } });
      }
    },
  );
});
