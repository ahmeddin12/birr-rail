import { randomUUID } from 'node:crypto';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

/** A free port, so the Sandbox can be told before boot where to post its webhooks. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) =>
    probe.close(() => {
      resolve();
    }),
  );
  return port;
}

describe('Birr Rail Sandbox checkout, end to end', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let merchant: TestMerchant;

  const createPayment = async (body: Record<string, unknown> = {}): Promise<PaymentResponse> => {
    const response = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050, ...body })
      .expect(201);
    return response.body as PaymentResponse;
  };

  const getPayment = async (id: string) =>
    (
      await request(baseUrl)
        .get(`/v1/payments/${id}`)
        .set('Authorization', `Bearer ${merchant.key}`)
        .expect(200)
    ).body as PaymentResponse;

  /** The checkout page's path, taken from the URL the API gave the merchant. */
  const checkoutPath = (payment: PaymentResponse) => new URL(payment.checkout_url ?? '').pathname;

  const press = (payment: PaymentResponse, button: 'pay' | 'decline') =>
    request(baseUrl)
      .post(`${checkoutPath(payment)}/${button}`)
      .expect(303);

  const storedEvents = (txRef: string) =>
    prisma.providerWebhookEvent.findMany({
      where: { provider: 'sandbox', txRef },
      orderBy: { receivedAt: 'asc' },
    });

  const drain = async () => {
    const worker = app.get(WebhookWorker);
    while ((await worker.runOnce()) > 0) {
      // keep claiming
    }
  };

  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    app = await bootApp({
      envOverrides: {
        BIRRRAIL_SANDBOX_CHECKOUT_URL: `${baseUrl}/sandbox/checkout`,
        BIRRRAIL_SANDBOX_WEBHOOK_URL: `${baseUrl}/v1/webhooks/sandbox`,
      },
    });
    await app.listen(port, '127.0.0.1');
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Sandbox Checkout Merchant');
    await drain();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('the page', () => {
    it('shows the amount in birr with Pay and Decline, under a strict content policy', async () => {
      const payment = await createPayment();

      const page = await request(baseUrl).get(checkoutPath(payment)).expect(200);

      expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(page.headers['content-security-policy']).toContain("default-src 'none'");
      expect(page.headers['content-security-policy']).toContain("form-action 'self'");
      expect(page.headers['cache-control']).toBe('no-store');
      expect(page.text).toContain('450.50 ETB');
      expect(page.text).toContain('no real money moves');
      expect(page.text).toContain(`action="${payment.id}/pay"`);
      expect(page.text).toContain(`action="${payment.id}/decline"`);
      expect(page.text).not.toContain('<script');
    });

    it('answers 404 for an unknown reference without echoing it', async () => {
      const page = await request(baseUrl)
        .get(`/sandbox/checkout/${encodeURIComponent('<script>alert(1)</script>')}`)
        .expect(404);

      expect(page.text).toContain('No checkout with this reference');
      expect(page.text).not.toContain('alert(1)');
    });

    it('escapes the return URL it links back to', async () => {
      const payment = await createPayment({
        return_url: 'https://shop.example/done?next="><img src=x onerror=alert(1)>',
      });
      await press(payment, 'pay');

      const page = await request(baseUrl).get(checkoutPath(payment)).expect(200);

      expect(page.text).toContain('Payment succeeded.');
      expect(page.text).toContain(
        'href="https://shop.example/done?next=&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"',
      );
      expect(page.text).not.toContain('<img');
    });
  });

  describe('paying', () => {
    it('create → pay → signed webhook → worker → the merchant sees succeeded', async () => {
      const payment = await createPayment();
      expect(payment.status).toBe('pending');

      const pressed = await press(payment, 'pay');
      expect(pressed.headers.location).toBe(`../${payment.id}`);

      const events = await storedEvents(payment.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ eventType: 'charge.succeeded', status: 'received' });
      expect((await getPayment(payment.id)).status).toBe('pending'); // Not until the worker runs.

      await drain();

      expect((await getPayment(payment.id)).status).toBe('succeeded');
      expect((await storedEvents(payment.id))[0]?.outcome).toBe('applied');
    });

    it('decline → the merchant sees failed', async () => {
      const payment = await createPayment();
      await press(payment, 'decline');
      await drain();

      expect((await getPayment(payment.id)).status).toBe('failed');
    });

    it('a double-clicked Pay settles once and sends one webhook', async () => {
      const payment = await createPayment();

      await Promise.all([press(payment, 'pay'), press(payment, 'pay'), press(payment, 'pay')]);
      await press(payment, 'decline'); // Too late: the charge is already settled.
      await drain();

      expect(await storedEvents(payment.id)).toHaveLength(1);
      expect((await getPayment(payment.id)).status).toBe('succeeded');
    });
  });

  describe('misbehaving provider (sandbox_behavior)', () => {
    it('duplicate_webhook: three identical deliveries, one stored event, one status change', async () => {
      const payment = await createPayment({ metadata: { sandbox_behavior: 'duplicate_webhook' } });
      await press(payment, 'pay');
      await drain();

      expect(await storedEvents(payment.id)).toHaveLength(1);
      expect((await getPayment(payment.id)).status).toBe('succeeded');
      expect(
        await prisma.paymentEvent.count({
          where: { paymentId: payment.id, toStatus: 'succeeded' },
        }),
      ).toBe(1);
    });

    it('out_of_order: a stale failure after the success is ignored', async () => {
      const payment = await createPayment({ metadata: { sandbox_behavior: 'out_of_order' } });
      await press(payment, 'pay');
      await drain();

      const events = await storedEvents(payment.id);
      expect(events.map((event) => event.eventType)).toEqual(['charge.succeeded', 'charge.failed']);
      // The worker may process both at once. Both ask the provider and hear "succeeded", so
      // whichever locks the payment first applies it and the other finds it unchanged.
      expect(events.map((event) => event.outcome).sort()).toEqual(['applied', 'unchanged']);
      expect((await getPayment(payment.id)).status).toBe('succeeded');
      expect(
        await prisma.paymentEvent.count({
          where: { paymentId: payment.id, toStatus: 'succeeded' },
        }),
      ).toBe(1);
    });

    it('never_confirms: paid at the provider, but no webhook ever arrives', async () => {
      const payment = await createPayment({ metadata: { sandbox_behavior: 'never_confirms' } });
      await press(payment, 'pay');
      await drain();

      expect(await storedEvents(payment.id)).toHaveLength(0);
      // The gap Phase 5's reconciliation closes: pending here, succeeded at the provider.
      expect((await getPayment(payment.id)).status).toBe('pending');
      expect(
        (await prisma.sandboxCharge.findUniqueOrThrow({ where: { txRef: payment.id } })).status,
      ).toBe('succeeded');
    });
  });
});
