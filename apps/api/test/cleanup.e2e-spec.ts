import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSessionToken } from '../src/auth/console-session.js';
import { ConsoleSessionsService } from '../src/auth/console-sessions.service.js';
import { CleanupJob } from '../src/jobs/cleanup.job.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

describe('cleanup job', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let merchant: TestMerchant;

  const createPayment = (key: string) =>
    request(app.getHttpServer())
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', key)
      .send({ amount_minor: 1_000 })
      .expect(201);

  /** A provider webhook event as stored, in the given state, finished `daysAgo` days ago. */
  const webhookEvent = async (status: 'processed' | 'dead' | 'received', daysAgo: number) => {
    const event = await prisma.providerWebhookEvent.create({
      data: {
        provider: 'sandbox',
        providerEventId: `cleanup-${randomUUID()}`,
        eventType: 'charge.succeeded',
        txRef: randomUUID(),
        rawBody: new Uint8Array(Buffer.from('{"email":"abebe@example.com"}')),
        status,
        processedAt: status === 'received' ? null : new Date(),
      },
    });
    await prisma.$executeRaw`
      UPDATE provider_webhook_events
      SET received_at = now() - ${daysAgo}::int * interval '1 day',
          processed_at = CASE WHEN processed_at IS NULL THEN NULL
                              ELSE now() - ${daysAgo}::int * interval '1 day' END
      WHERE id = ${event.id}::uuid`;
    return event.id;
  };

  const exists = async (id: string) =>
    (await prisma.providerWebhookEvent.count({ where: { id } })) === 1;

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Cleanup Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  it('deletes idempotency keys older than 24 hours and keeps newer ones', async () => {
    const oldKey = randomUUID();
    const newKey = randomUUID();
    await createPayment(oldKey);
    await createPayment(newKey);
    await prisma.$executeRaw`
      UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE key = ${oldKey}`;

    await app.get(CleanupJob).run();

    expect(await prisma.idempotencyKey.count({ where: { key: oldKey } })).toBe(0);
    expect(await prisma.idempotencyKey.count({ where: { key: newKey } })).toBe(1);
  });

  it('after that, a retry with the expired key is a new request: the documented contract', async () => {
    const key = randomUUID();
    const first = (await createPayment(key)).body as PaymentResponse;
    await prisma.$executeRaw`
      UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE key = ${key}`;
    await app.get(CleanupJob).run();

    const second = await createPayment(key);

    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect((second.body as PaymentResponse).id).not.toBe(first.id);
  });

  it('deletes processed provider webhooks after 30 days, with the customer details they hold', async () => {
    const old = await webhookEvent('processed', 31);
    const recent = await webhookEvent('processed', 29);

    await app.get(CleanupJob).run();

    expect(await exists(old)).toBe(false);
    expect(await exists(recent)).toBe(true);
  });

  it('keeps dead and unprocessed events, however old: a person or the worker still needs them', async () => {
    const dead = await webhookEvent('dead', 90);
    const waiting = await webhookEvent('received', 90);

    await app.get(CleanupJob).run();

    expect(await exists(dead)).toBe(true);
    expect(await exists(waiting)).toBe(true);
  });

  it('deletes Console sessions once they have expired, and keeps live ones', async () => {
    const live = await app.get(ConsoleSessionsService).open(merchant.keyId);
    const expired = await app.get(ConsoleSessionsService).open(merchant.keyId);
    await prisma.$executeRaw`
      UPDATE console_sessions
      SET created_at = now() - interval '9 hours', expires_at = now() - interval '1 hour'
      WHERE token_hash = ${hashSessionToken(expired.token)}`;
    const sessionsWith = (token: string) =>
      prisma.consoleSession.count({ where: { tokenHash: hashSessionToken(token) } });

    await app.get(CleanupJob).run();

    expect(await sessionsWith(expired.token)).toBe(0);
    expect(await sessionsWith(live.token)).toBe(1);
  });

  it('works through a backlog bigger than one batch', async () => {
    await prisma.$executeRaw`
      INSERT INTO idempotency_keys
        (merchant_id, key, request_method, request_path, request_hash, locked_until, created_at)
      SELECT ${merchant.id}::uuid, 'backlog-' || n, 'POST', '/v1/payments', repeat('a', 64),
             now(), now() - interval '2 days'
      FROM generate_series(1, 2500) AS n`;

    const result = JSON.parse(await app.get(CleanupJob).run()) as { idempotencyKeys: number };

    expect(result.idempotencyKeys).toBeGreaterThanOrEqual(2_500);
    expect(await prisma.idempotencyKey.count({ where: { key: { startsWith: 'backlog-' } } })).toBe(
      0,
    );
  });
});
