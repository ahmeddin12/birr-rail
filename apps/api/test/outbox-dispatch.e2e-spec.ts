import type { Server } from 'node:http';
import { verifyTimestamped } from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import { OutboxDispatcher } from '../src/outbox/outbox-dispatcher.js';
import type { WebhookEventBody } from '../src/outbox/outbox-event.js';
import { OutboxQueueService } from '../src/outbox/outbox-queue.service.js';
import type { WebhookEndpointResponse } from '../src/outbox/webhook-endpoints.controller.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { FakeDns } from './support/fake-dns.js';
import { type TestMerchant, createMerchantWithKey, insertPayment } from './support/fixtures.js';
import { WebhookReceiver } from './support/webhook-receiver.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);
const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;

/** Everything one outbound-webhook test file needs, booted with a given SSRF policy. */
async function setUp(allowPrivateTargets: boolean) {
  const dns = new FakeDns();
  const app: INestApplication<Server> = await bootApp({
    envOverrides: { BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: String(allowPrivateTargets) },
    providers: [dns.provider],
  });
  const prisma = app.get(PrismaService);
  // Events other test files left behind belong to merchants without a reachable endpoint.
  // Finish them now so this file's dispatcher only ever sends its own.
  await prisma.$executeRaw`
    UPDATE outbox_events SET status = 'no_endpoint', finished_at = now()
    WHERE status = 'pending'`;
  return { app, dns, prisma };
}

describe('Outbox dispatch (development mode: deliveries to a local receiver)', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let dns: FakeDns;
  let dispatcher: OutboxDispatcher;
  const receiver = new WebhookReceiver();

  const registerEndpoint = async (merchant: TestMerchant, url: string) =>
    (
      await request(app.getHttpServer())
        .put('/v1/merchant/webhook-endpoint')
        .set('Authorization', `Bearer ${merchant.key}`)
        .send({ url })
        .expect(200)
    ).body as WebhookEndpointResponse;

  /** A merchant with an endpoint on the receiver, and its signing secret. */
  const merchantWithEndpoint = async (name: string) => {
    const merchant = await createMerchantWithKey(app, name);
    const { secret } = await registerEndpoint(merchant, `http://127.0.0.1:${receiver.port}/hooks`);
    return { merchant, secret: secret ?? '' };
  };

  /** A status change, which writes one outbox event. Returns the event as stored. */
  const paymentSucceeds = async (merchant: TestMerchant) => {
    const payment = await insertPayment(app, merchant.id, 'pending');
    await app.get(PaymentsService).transition(payment.id, 'succeeded', 'test');
    return prisma.outboxEvent.findFirstOrThrow({ where: { paymentId: payment.id } });
  };

  const publicId = (event: { payload: unknown }) => (event.payload as WebhookEventBody).id;

  const drain = async () => {
    while ((await dispatcher.runOnce()) > 0) {
      // keep claiming
    }
  };

  const makeDue = (id: string) => prisma.$executeRaw`
    UPDATE outbox_events
    SET available_at = now(), locked_until = CASE WHEN locked_until IS NULL THEN NULL ELSE now() END
    WHERE id = ${id}::uuid`;

  const stored = (id: string) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    await receiver.start();
    ({ app, prisma, dns } = await setUp(true));
    dispatcher = app.get(OutboxDispatcher);
  });

  afterAll(async () => {
    await app.close();
    await receiver.stop();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    receiver.respond = () => ({ status: 200 });
  });

  describe('delivery', () => {
    it('POSTs the event, signed so the merchant can verify it, and records the attempt', async () => {
      const { merchant, secret } = await merchantWithEndpoint('Dispatch Merchant 1');
      const event = await paymentSucceeds(merchant);

      await drain();

      const [delivery] = receiver.deliveriesOf(publicId(event));
      expect(delivery).toBeDefined();
      expect(delivery?.path).toBe('/hooks');
      expect(delivery?.headers['content-type']).toBe('application/json');
      expect(JSON.parse(delivery?.body ?? '')).toEqual(event.payload);
      // What a merchant's code does: check the signature over the exact bytes received.
      const signature = String(delivery?.headers['birr-rail-signature']);
      const now = Math.floor(Date.now() / 1000);
      expect(verifyTimestamped(secret, signature, Buffer.from(delivery?.body ?? ''), now)).toBe(
        true,
      );
      expect(
        verifyTimestamped('wrong-secret', signature, Buffer.from(delivery?.body ?? ''), now),
      ).toBe(false);

      expect(await stored(event.id)).toMatchObject({ status: 'delivered', attempts: 1 });
      expect(
        await prisma.webhookDelivery.findMany({
          where: { outboxEventId: event.id },
          select: { attempt: true, statusCode: true, error: true },
        }),
      ).toEqual([{ attempt: 1, statusCode: 200, error: null }]);
    });

    it('retries a failed delivery with backoff, sending the same event id again', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Merchant 2');
      let failures = 1; // The first attempt fails, the next succeeds.
      receiver.respond = () => (failures-- > 0 ? { status: 500 } : { status: 200 });
      const event = await paymentSucceeds(merchant);

      await drain();

      const waiting = await stored(event.id);
      expect(waiting).toMatchObject({ status: 'pending', attempts: 1 });
      expect(waiting.lastError).toContain('HTTP 500');
      expect(waiting.availableAt.getTime()).toBeGreaterThan(Date.now() + 1_000);

      await makeDue(event.id);
      await drain();

      expect(await stored(event.id)).toMatchObject({ status: 'delivered', attempts: 2 });
      expect(receiver.deliveriesOf(publicId(event))).toHaveLength(2);
      const attempts = await prisma.webhookDelivery.findMany({
        where: { outboxEventId: event.id },
        orderBy: { attempt: 'asc' },
        select: { attempt: true, statusCode: true },
      });
      expect(attempts).toEqual([
        { attempt: 1, statusCode: 500 },
        { attempt: 2, statusCode: 200 },
      ]);
    });

    it('never follows a redirect: a 3xx is a failed delivery', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Merchant 3');
      receiver.respond = () => ({
        status: 302,
        headers: { Location: `http://127.0.0.1:${receiver.port}/somewhere-else` },
      });
      const event = await paymentSucceeds(merchant);

      await drain();

      expect(receiver.received.filter((hit) => hit.path === '/somewhere-else')).toHaveLength(0);
      expect(await stored(event.id)).toMatchObject({ status: 'pending', attempts: 1 });
      expect(
        await prisma.webhookDelivery.findFirst({ where: { outboxEventId: event.id } }),
      ).toMatchObject({ statusCode: 302 });
    });

    it('connects to the address it checked, not to a second lookup (DNS pinning)', async () => {
      // .test names never resolve in real DNS, so a delivery proves the pinned answer was used.
      dns.set('pinned.test', ['127.0.0.1']);
      const merchant = await createMerchantWithKey(app, 'Dispatch Pinned');
      await registerEndpoint(merchant, `http://pinned.test:${receiver.port}/pinned`);
      const event = await paymentSucceeds(merchant);

      await drain();

      expect(await stored(event.id)).toMatchObject({ status: 'delivered' });
      expect(receiver.deliveriesOf(publicId(event))[0]?.headers.host).toBe(
        `pinned.test:${receiver.port}`,
      );
    });

    it('finishes an event as no_endpoint when the merchant has none, without retrying', async () => {
      const merchant = await createMerchantWithKey(app, 'Dispatch No Endpoint');
      const event = await paymentSucceeds(merchant);

      await drain();

      expect(await stored(event.id)).toMatchObject({ status: 'no_endpoint', attempts: 1 });
      expect(receiver.deliveriesOf(publicId(event))).toHaveLength(0);
    });
  });

  describe('dead events and manual retry', () => {
    const retry = (merchant: TestMerchant, id: string) =>
      request(app.getHttpServer())
        .post(`/v1/outbox/${id}/retry`)
        .set('Authorization', `Bearer ${merchant.key}`);

    it('marks an event dead after its last attempt; a retry queues it with fresh attempts', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Dead');
      receiver.respond = () => ({ status: 503 });
      const event = await paymentSucceeds(merchant);
      const maxAttempts = 12;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        await makeDue(event.id);
        await drain();
      }

      const dead = await stored(event.id);
      expect(dead).toMatchObject({ status: 'dead', attempts: maxAttempts });
      expect(dead.finishedAt).toBeInstanceOf(Date);
      await makeDue(event.id);
      await drain();
      expect(receiver.deliveriesOf(publicId(event))).toHaveLength(maxAttempts);

      receiver.respond = () => ({ status: 200 });
      expect((await retry(merchant, publicId(event)).expect(202)).body).toEqual({
        id: publicId(event),
        object: 'event',
        status: 'pending',
      });
      expect(await stored(event.id)).toMatchObject({ status: 'pending', attempts: 0 });

      await drain();

      expect(await stored(event.id)).toMatchObject({ status: 'delivered', attempts: 1 });
    });

    it('retries an event that had no endpoint, once the merchant has one', async () => {
      const merchant = await createMerchantWithKey(app, 'Dispatch Late Endpoint');
      const event = await paymentSucceeds(merchant);
      await drain();
      await registerEndpoint(merchant, `http://127.0.0.1:${receiver.port}/late`);

      await retry(merchant, publicId(event)).expect(202);
      await drain();

      expect(await stored(event.id)).toMatchObject({ status: 'delivered' });
    });

    it("cannot requeue another merchant's dead event: 404, and it stays dead", async () => {
      const { merchant: owner } = await merchantWithEndpoint('Dispatch Dead Owner');
      const other = await createMerchantWithKey(app, 'Dispatch Dead Other');
      const event = await paymentSucceeds(owner);
      await prisma.$executeRaw`
        UPDATE outbox_events SET status = 'dead', finished_at = now() WHERE id = ${event.id}::uuid`;

      expect(errorOf(await retry(other, publicId(event)).expect(404)).code).toBe('event_not_found');
      expect(await stored(event.id)).toMatchObject({ status: 'dead' });
    });

    it("refuses to retry another merchant's event, a delivered one, or a malformed id", async () => {
      const { merchant: owner } = await merchantWithEndpoint('Dispatch Retry Owner');
      const other = await createMerchantWithKey(app, 'Dispatch Retry Other');
      const event = await paymentSucceeds(owner);
      await drain();

      expect(errorOf(await retry(other, publicId(event)).expect(404)).code).toBe('event_not_found');
      expect(errorOf(await retry(owner, publicId(event)).expect(409)).code).toBe(
        'event_not_retryable',
      );
      expect(errorOf(await retry(owner, 'evt_not-a-uuid').expect(404)).code).toBe(
        'event_not_found',
      );
      await request(app.getHttpServer())
        .post(`/v1/outbox/${publicId(event)}/retry`)
        .expect(401);
    });
  });

  describe('concurrency and crashes', () => {
    // Earlier tests leave events waiting for a retry a few seconds away. One coming due in the
    // middle of a test here would be claimed instead of the test's own event: retire them first.
    beforeEach(async () => {
      await prisma.$executeRaw`
        UPDATE outbox_events SET status = 'no_endpoint', finished_at = now()
        WHERE status = 'pending'`;
    });

    // The Phase 4 headline: many dispatchers, one delivery per event.
    it.each(rounds)(
      'round %i: 10 dispatchers at once deliver each event exactly once',
      async (round) => {
        const { merchant } = await merchantWithEndpoint(`Dispatch Race ${round}`);
        const events = await Promise.all(
          Array.from({ length: 5 }, () => paymentSucceeds(merchant)),
        );

        await Promise.all(Array.from({ length: 10 }, () => dispatcher.runOnce()));
        await drain();

        for (const event of events) {
          expect(receiver.deliveriesOf(publicId(event))).toHaveLength(1);
          expect(await stored(event.id)).toMatchObject({ status: 'delivered', attempts: 1 });
        }
      },
    );

    it('a dispatcher that dies before sending loses the event to another once its lease runs out', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Crash Before');
      const event = await paymentSucceeds(merchant);
      await drain();
      const second = await paymentSucceeds(merchant);

      const [abandoned] = await app.get(OutboxQueueService).claim(1); // ...and the process dies.
      expect(abandoned?.id).toBe(second.id);
      expect(await dispatcher.runOnce()).toBe(0); // The lease still protects it.

      await makeDue(second.id);
      await drain();

      expect(receiver.deliveriesOf(publicId(second))).toHaveLength(1);
      expect(await stored(second.id)).toMatchObject({ status: 'delivered', attempts: 2 });
      expect(receiver.deliveriesOf(publicId(event))).toHaveLength(1);
    });

    it('a dispatcher overtaken after its lease ran out cannot release or finish for the new holder', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Overtaken');
      await drain();
      const event = await paymentSucceeds(merchant);
      const queue = app.get(OutboxQueueService);

      const [slow] = await queue.claim(1);
      await makeDue(event.id);
      const [current] = await queue.claim(1);
      if (slow === undefined || current === undefined) throw new Error('claims failed');
      expect([slow.attempts, current.attempts]).toEqual([1, 2]);

      expect(await queue.fail(slow, new Error('slow dispatcher timed out'))).toBe('superseded');
      expect(await queue.finish(slow, 'delivered')).toBe(false);
      const row = await stored(event.id);
      expect(row).toMatchObject({ status: 'pending', attempts: 2, lastError: null });
      expect(row.lockedUntil?.getTime()).toBeGreaterThan(Date.now());

      expect(await queue.finish(current, 'delivered')).toBe(true);
    });

    it('a dispatcher that dies after the merchant got the event leads to a second delivery, same id', async () => {
      const { merchant } = await merchantWithEndpoint('Dispatch Crash After');
      const event = await paymentSucceeds(merchant);
      const queue = app.get(OutboxQueueService);
      // The merchant receives the POST, then the process dies before recording it.
      vi.spyOn(queue, 'finish').mockImplementationOnce(() => new Promise<boolean>(() => undefined));

      void dispatcher.runOnce();
      await vi.waitFor(() => {
        expect(receiver.deliveriesOf(publicId(event))).toHaveLength(1);
      });
      expect(await stored(event.id)).toMatchObject({ status: 'pending', attempts: 1 });

      await makeDue(event.id); // Its lease runs out; another dispatcher takes over.
      await drain();

      // At least once: delivered twice, with the same event id for the merchant to dedupe on.
      expect(receiver.deliveriesOf(publicId(event))).toHaveLength(2);
      expect(await stored(event.id)).toMatchObject({ status: 'delivered', attempts: 2 });
    });
  });
});

describe('Outbox dispatch with SSRF protection on (production rules)', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let dns: FakeDns;
  const receiver = new WebhookReceiver();

  const drain = async () => {
    const dispatcher = app.get(OutboxDispatcher);
    while ((await dispatcher.runOnce()) > 0) {
      // keep claiming
    }
  };

  const eventFor = async (merchant: TestMerchant) => {
    const payment = await insertPayment(app, merchant.id, 'pending');
    await app.get(PaymentsService).transition(payment.id, 'succeeded', 'test');
    return prisma.outboxEvent.findFirstOrThrow({ where: { paymentId: payment.id } });
  };

  beforeAll(async () => {
    await receiver.start();
    ({ app, prisma, dns } = await setUp(false));
  });

  afterAll(async () => {
    await app.close();
    await receiver.stop();
  });

  it('refuses at delivery a name that resolved publicly at registration but now points inside (DNS rebinding)', async () => {
    dns.set('rebind.example', ['93.184.215.14']);
    const merchant = await createMerchantWithKey(app, 'SSRF Rebind');
    await request(app.getHttpServer())
      .put('/v1/merchant/webhook-endpoint')
      .set('Authorization', `Bearer ${merchant.key}`)
      .send({ url: 'https://rebind.example/hooks' })
      .expect(200);
    dns.set('rebind.example', ['127.0.0.1']);
    const event = await eventFor(merchant);

    await drain();

    expect(
      await prisma.webhookDelivery.findFirst({ where: { outboxEventId: event.id } }),
    ).toMatchObject({ statusCode: null, error: 'destination refused: private_address' });
    expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: 'pending',
      attempts: 1,
    });
    expect(receiver.received).toHaveLength(0);
  });

  it.each([
    `http://127.0.0.1:0/hooks`,
    'https://169.254.169.254/latest/meta-data/iam',
    'https://10.0.0.5/admin',
    'https://[::1]/hooks',
    'https://internal.example/hooks',
  ])('checks again at delivery, so a stored %s is never called', async (url) => {
    // As if registered under older rules: written straight to the database.
    const merchant = await createMerchantWithKey(app, `SSRF Stored ${url}`);
    await prisma.webhookEndpoint.create({
      data: { merchantId: merchant.id, url: url.replace(':0', `:${receiver.port}`) },
    });
    const event = await eventFor(merchant);

    await drain();

    const attempt = await prisma.webhookDelivery.findFirst({ where: { outboxEventId: event.id } });
    expect(attempt?.statusCode).toBeNull();
    expect(attempt?.error).toMatch(/^destination refused: (private_address|https_required)$/);
    expect(receiver.received).toHaveLength(0);
  });
});
