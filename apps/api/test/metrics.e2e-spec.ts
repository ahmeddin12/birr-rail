import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const TOKEN = 'e2e-only-metrics-token-0123456789abcdef';

/** The value of one sample, e.g. value(text, 'birrrail_payments_by_status{status="pending"}'). */
function value(text: string, series: string): number {
  const line = text.split('\n').find((candidate) => candidate.startsWith(`${series} `));
  if (line === undefined) throw new Error(`${series} is not in the metrics`);
  return Number(line.slice(series.length + 1));
}

describe('GET /metrics', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let merchant: TestMerchant;

  const scrape = async () => {
    const response = await request(app.getHttpServer())
      .get('/metrics')
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(200);
    expect(response.headers['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8');
    return response.text;
  };

  beforeAll(async () => {
    app = await bootApp({ envOverrides: { BIRRRAIL_METRICS_TOKEN: TOKEN } });
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Metrics Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses a scrape without the token, or with another one', async () => {
    for (const authorization of [undefined, 'Bearer wrong', `Bearer ${TOKEN}x`, merchant.key]) {
      const call = request(app.getHttpServer()).get('/metrics');
      const response = await (authorization === undefined
        ? call
        : call.set('Authorization', authorization));
      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ error: { code: 'invalid_metrics_token' } });
    }
  });

  it('counts a new payment, and its announcement waiting to be delivered', async () => {
    const before = await scrape();
    await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050 })
      .expect(201);
    const after = await scrape();

    expect(value(after, 'birrrail_payments_created_total')).toBe(
      value(before, 'birrrail_payments_created_total') + 1,
    );
    const pending = 'birrrail_payments_by_status{status="pending"}';
    expect(value(after, pending)).toBe(value(before, pending) + 1);
    expect(value(after, 'birrrail_outbox_pending')).toBe(
      value(before, 'birrrail_outbox_pending') + 1,
    );
  });

  it('reports how long the oldest provider webhook has waited, and failed deliveries', async () => {
    const before = await scrape();
    await prisma.providerWebhookEvent.create({
      data: {
        provider: 'sandbox',
        providerEventId: `metrics-${randomUUID()}`,
        eventType: 'charge.succeeded',
        rawBody: new Uint8Array(Buffer.from('{}')),
        receivedAt: new Date(Date.now() - 600_000),
        // Not due yet, so no worker in another test file would pick it up.
        availableAt: new Date(Date.now() + 3_600_000),
      },
    });
    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { merchantId: merchant.id } });
    await prisma.webhookDelivery.create({
      data: {
        outboxEventId: event.id,
        attempt: 1,
        url: 'https://shop.test/hooks',
        statusCode: 500,
        durationMs: 12,
      },
    });
    const after = await scrape();

    expect(value(after, 'birrrail_webhook_processing_lag_seconds')).toBeGreaterThanOrEqual(600);
    expect(value(after, 'birrrail_delivery_failures_total')).toBe(
      value(before, 'birrrail_delivery_failures_total') + 1,
    );
  });
});

describe('GET /metrics without a token configured', () => {
  it('does not exist', async () => {
    const app = await bootApp({ envOverrides: { BIRRRAIL_METRICS_TOKEN: '' } });
    try {
      const response = await request(app.getHttpServer())
        .get('/metrics')
        .set('Authorization', 'Bearer anything');
      expect(response.status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
