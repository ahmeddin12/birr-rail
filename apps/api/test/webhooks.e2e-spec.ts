import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type PaymentProvider,
  SANDBOX_SIGNATURE_HEADER,
  type SandboxWebhookEvent,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import type { WebhookAck } from '../src/webhooks/webhooks.controller.js';
import { bootApp } from './support/app.js';
import { createMerchantWithKey, insertPayment } from './support/fixtures.js';

const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;
const ackOf = (response: { body: unknown }) => response.body as WebhookAck;
const nowSeconds = () => Math.floor(Date.now() / 1000);

describe('POST /v1/webhooks/sandbox', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let secret: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;

  const sandboxEvent = (overrides: Partial<SandboxWebhookEvent> = {}): SandboxWebhookEvent => ({
    id: `sbx_evt_${randomUUID()}`,
    type: 'charge.succeeded',
    created_at: new Date().toISOString(),
    data: { tx_ref: randomUUID(), status: 'succeeded' },
    ...overrides,
  });

  /** Sends exact bytes: supertest passes a string body through untouched. */
  const deliver = (body: string, headers: Record<string, string>, provider = 'sandbox') =>
    request(baseUrl)
      .post(`/v1/webhooks/${provider}`)
      .set('Content-Type', 'application/json')
      .set(headers)
      .send(body);

  const deliverSigned = (event: SandboxWebhookEvent, at = nowSeconds()) => {
    const { body, signature } = signSandboxWebhook(event, secret, at);
    return deliver(body, { [SANDBOX_SIGNATURE_HEADER]: signature });
  };

  const storedEvents = (providerEventId: string) =>
    prisma.providerWebhookEvent.findMany({ where: { provider: 'sandbox', providerEventId } });

  beforeAll(async () => {
    app = await bootApp();
    // A real listening server, so concurrent deliveries hit one app instance in parallel.
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    secret = app.get<Env>(ENV).BIRRRAIL_SANDBOX_WEBHOOK_SECRET;
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('a correctly signed webhook', () => {
    it('is stored as a received event and acknowledged with 200, without an API key', async () => {
      const event = sandboxEvent();
      const response = await deliverSigned(event).expect(200);

      expect(ackOf(response)).toEqual({ received: true, duplicate: false });
      expect(await storedEvents(event.id)).toEqual([
        expect.objectContaining({
          provider: 'sandbox',
          providerEventId: event.id,
          eventType: 'charge.succeeded',
          txRef: event.data.tx_ref,
          status: 'received',
          attempts: 0,
          outcome: null,
          processedAt: null,
        }),
      ]);
    });

    it('is stored as the exact bytes received, not as re-serialized JSON', async () => {
      const id = `sbx_evt_${randomUUID()}`;
      // Odd spacing and key order: re-serializing would change both.
      const body = `{ "type": "charge.succeeded",  "id": "${id}", "data": {"tx_ref": "${randomUUID()}"} }`;
      // Signed over the literal string: signSandboxWebhook would serialize its own copy.
      const at = nowSeconds();
      await deliver(body, {
        [SANDBOX_SIGNATURE_HEADER]: `t=${at},v1=${hmac(secret, `${at}.${body}`)}`,
      }).expect(200);

      const [stored] = await storedEvents(id);
      expect(Buffer.from(stored?.rawBody ?? []).toString('utf8')).toBe(body);
    });

    it('never asks the provider or touches the payment while receiving', async () => {
      const merchant = await createMerchantWithKey(app, 'Webhook Receive Merchant');
      const payment = await insertPayment(app, merchant.id, 'pending');
      const verify = vi.spyOn(sandbox, 'verifyPayment');

      await deliverSigned(
        sandboxEvent({ data: { tx_ref: payment.id, status: 'succeeded' } }),
      ).expect(200);

      expect(verify).not.toHaveBeenCalled();
      expect(
        await prisma.payment.findUniqueOrThrow({
          where: { id: payment.id },
          select: { status: true, version: true },
        }),
      ).toEqual({ status: 'pending', version: 0 });
      expect(await prisma.paymentEvent.count({ where: { paymentId: payment.id } })).toBe(0);
    });
  });

  describe('duplicates', () => {
    // The Phase 3 headline, receiving side: a provider's retries, or two deliveries racing,
    // must store one event. Repeated because a race that is lost only sometimes still fails.
    it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
      'round %i: 10 identical deliveries at once store one event and all get 200',
      async () => {
        const event = sandboxEvent();
        const { body, signature } = signSandboxWebhook(event, secret);

        const responses = await Promise.all(
          Array.from({ length: 10 }, () =>
            deliver(body, { [SANDBOX_SIGNATURE_HEADER]: signature }),
          ),
        );

        expect(responses.map((response) => response.status)).toEqual(Array(10).fill(200));
        expect(responses.filter((response) => !ackOf(response).duplicate)).toHaveLength(1);
        expect(await storedEvents(event.id)).toHaveLength(1);
      },
    );

    it('treats a later redelivery, signed again with a new timestamp, as the same event', async () => {
      const event = sandboxEvent();
      await deliverSigned(event, nowSeconds() - 120).expect(200);

      const retry = await deliverSigned(event).expect(200);

      expect(ackOf(retry)).toEqual({ received: true, duplicate: true });
      expect(await storedEvents(event.id)).toHaveLength(1);
    });

    it('keeps events with different ids apart, even for the same payment', async () => {
      const txRef = randomUUID();
      const first = sandboxEvent({
        data: { tx_ref: txRef, status: 'failed' },
        type: 'charge.failed',
      });
      const second = sandboxEvent({ data: { tx_ref: txRef, status: 'succeeded' } });
      await deliverSigned(first).expect(200);
      await deliverSigned(second).expect(200);

      expect(await prisma.providerWebhookEvent.count({ where: { txRef } })).toBe(2);
    });
  });

  describe('refused webhooks store nothing', () => {
    it.each<[string, (event: SandboxWebhookEvent) => Record<string, string>, string?]>([
      ['no signature', () => ({})],
      [
        'a signature made with another secret',
        (event) => ({
          [SANDBOX_SIGNATURE_HEADER]: signSandboxWebhook(event, 'not-the-real-secret').signature,
        }),
      ],
      [
        'a signature older than five minutes (a replay)',
        (event) => ({
          [SANDBOX_SIGNATURE_HEADER]: signSandboxWebhook(event, secret, nowSeconds() - 301)
            .signature,
        }),
      ],
      ['a malformed signature header', () => ({ [SANDBOX_SIGNATURE_HEADER]: 'v1=abc' })],
    ])('401 for %s', async (_case, headersFor) => {
      const event = sandboxEvent();
      const response = await deliver(JSON.stringify(event), headersFor(event)).expect(401);

      expect(errorOf(response)).toMatchObject({
        type: 'authentication_error',
        code: 'webhook_signature_invalid',
      });
      expect(await storedEvents(event.id)).toHaveLength(0);
    });

    it('401 for a body changed after signing, e.g. a forged status', async () => {
      const event = sandboxEvent({
        type: 'charge.failed',
        data: { tx_ref: randomUUID(), status: 'failed' },
      });
      const { body, signature } = signSandboxWebhook(event, secret);
      const forged = body.replace('"status":"failed"', '"status":"succeeded"');

      await deliver(forged, { [SANDBOX_SIGNATURE_HEADER]: signature }).expect(401);
      expect(await storedEvents(event.id)).toHaveLength(0);
    });

    it('400 for a correctly signed body that is not an event', async () => {
      const body = JSON.stringify({ hello: 'world' });
      const at = nowSeconds();
      const response = await deliver(body, {
        [SANDBOX_SIGNATURE_HEADER]: `t=${at},v1=${hmac(secret, `${at}.${body}`)}`,
      }).expect(400);

      expect(errorOf(response).code).toBe('webhook_payload_invalid');
      expect(await prisma.providerWebhookEvent.count({ where: { eventType: 'hello' } })).toBe(0);
    });

    it('400 when the body is not sent as JSON, since there are no bytes to verify', async () => {
      const event = sandboxEvent();
      const { body, signature } = signSandboxWebhook(event, secret);
      const response = await request(baseUrl)
        .post('/v1/webhooks/sandbox')
        .set('Content-Type', 'text/plain')
        .set(SANDBOX_SIGNATURE_HEADER, signature)
        .send(body)
        .expect(400);

      expect(errorOf(response).code).toBe('webhook_body_unreadable');
      expect(await storedEvents(event.id)).toHaveLength(0);
    });

    it.each(['paypal', 'chapa'])('404 for %s, a provider not enabled here', async (provider) => {
      const event = sandboxEvent();
      const { body, signature } = signSandboxWebhook(event, secret);
      const response = await deliver(body, { [SANDBOX_SIGNATURE_HEADER]: signature }, provider);

      expect(response.status).toBe(404);
      expect(errorOf(response).code).toBe('webhook_endpoint_not_found');
    });
  });
});

describe('POST /v1/webhooks/chapa, with Chapa test mode enabled', () => {
  const CHAPA_SECRET_KEY = 'CHASECK_TEST-e2eOnlyKeyNeverSentAnywhere';
  const WEBHOOK_SECRET = 'e2e-chapa-dashboard-secret-hash';
  let app: INestApplication<Server>;
  let prisma: PrismaService;

  const chapaBody = (txRef: string, extra = '') =>
    `{"event":"charge.success","first_name":"Abebe","email":"abebe@example.com","amount":"450.50","currency":"ETB","status":"success","mode":"test","tx_ref":"${txRef}"${extra}}`;

  const deliver = (body: string, headers: Record<string, string>) =>
    request(app.getHttpServer())
      .post('/v1/webhooks/chapa')
      .set('Content-Type', 'application/json')
      .set(headers)
      .send(body);

  const sha256 = (body: string) => createHash('sha256').update(body).digest('hex');

  beforeAll(async () => {
    app = await bootApp({
      envOverrides: {
        BIRRRAIL_CHAPA_SECRET_KEY: CHAPA_SECRET_KEY,
        BIRRRAIL_CHAPA_WEBHOOK_SECRET: WEBHOOK_SECRET,
      },
    });
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('stores a webhook signed in x-chapa-signature, keyed by the hash of its bytes', async () => {
    const txRef = randomUUID();
    const body = chapaBody(txRef);

    await deliver(body, { 'x-chapa-signature': hmac(WEBHOOK_SECRET, body) }).expect(200);

    expect(
      await prisma.providerWebhookEvent.findMany({
        where: { provider: 'chapa', txRef },
        select: { providerEventId: true, eventType: true, status: true },
      }),
    ).toEqual([{ providerEventId: sha256(body), eventType: 'charge.success', status: 'received' }]);
  });

  it('stores identical bytes once, and a changed body as a separate event', async () => {
    const txRef = randomUUID();
    const body = chapaBody(txRef);
    const changed = chapaBody(txRef, ',"updated_at":"2027-01-15T08:00:05Z"');

    await deliver(body, { 'x-chapa-signature': hmac(WEBHOOK_SECRET, body) }).expect(200);
    await deliver(body, { 'x-chapa-signature': hmac(WEBHOOK_SECRET, body) }).expect(200);
    await deliver(changed, { 'x-chapa-signature': hmac(WEBHOOK_SECRET, changed) }).expect(200);

    expect(await prisma.providerWebhookEvent.count({ where: { provider: 'chapa', txRef } })).toBe(
      2,
    );
  });

  it.each<[string, (body: string) => Record<string, string>]>([
    [
      'only the static Chapa-Signature, HMAC(secret, secret)',
      () => ({ 'chapa-signature': hmac(WEBHOOK_SECRET, WEBHOOK_SECRET) }),
    ],
    [
      'a signature made with the API secret key instead of the webhook secret',
      (body) => ({ 'x-chapa-signature': hmac(CHAPA_SECRET_KEY, body) }),
    ],
    ['no signature at all', () => ({})],
  ])('refuses %s with 401 and stores nothing', async (_case, headersFor) => {
    const txRef = randomUUID();
    const body = chapaBody(txRef);

    await deliver(body, headersFor(body)).expect(401);
    expect(await prisma.providerWebhookEvent.count({ where: { txRef } })).toBe(0);
  });
});

function hmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}
