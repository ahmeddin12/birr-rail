import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { verifyTimestamped } from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OutboxStatus } from '../src/generated/prisma/enums.js';
import { OutboxDispatcher } from '../src/outbox/outbox-dispatcher.js';
import type { WebhookEventBody } from '../src/outbox/outbox-event.js';
import type { WebhookEndpointResponse } from '../src/outbox/webhook-endpoints.controller.js';
import type { WebhookEventResponse } from '../src/outbox/webhook-event.response.js';
import type { Page } from '../src/pagination/cursor.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey, insertPayment } from './support/fixtures.js';
import { WebhookReceiver } from './support/webhook-receiver.js';

describe('Webhook events for the Console', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  const receiver = new WebhookReceiver();

  const api = (merchant: TestMerchant) => ({
    list: (query = '') =>
      request(app.getHttpServer())
        .get(`/v1/outbox/events${query}`)
        .set('Authorization', `Bearer ${merchant.key}`),
    get: (id: string) =>
      request(app.getHttpServer())
        .get(`/v1/outbox/events/${id}`)
        .set('Authorization', `Bearer ${merchant.key}`),
    sendTest: () =>
      request(app.getHttpServer())
        .post('/v1/merchant/webhook-endpoint/test')
        .set('Authorization', `Bearer ${merchant.key}`),
  });
  const listed = async (merchant: TestMerchant, query = '') =>
    ((await api(merchant).list(query).expect(200)).body as Page<WebhookEventResponse>).data;

  /** One payment status change, so one outbox event, then put in the given delivery state. */
  const event = async (
    merchant: TestMerchant,
    status: OutboxStatus = 'pending',
    attempts = 0,
  ): Promise<string> => {
    const payment = await insertPayment(app, merchant.id, 'pending');
    await app.get(PaymentsService).transition(payment.id, 'succeeded', 'test');
    const { id } = await prisma.outboxEvent.findFirstOrThrow({ where: { paymentId: payment.id } });
    await prisma.outboxEvent.update({
      where: { id },
      data: {
        status,
        attempts,
        lastError: attempts > 0 ? 'HTTP 503' : null,
        finishedAt: status === 'pending' ? null : new Date(),
      },
    });
    return `evt_${id}`;
  };

  beforeAll(async () => {
    await receiver.start();
    app = await bootApp({ envOverrides: { BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' } });
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await receiver.stop();
  });

  describe('GET /v1/outbox/events', () => {
    let merchant: TestMerchant;
    const states: Record<string, string> = {};

    beforeAll(async () => {
      merchant = await createMerchantWithKey(app, 'Events Merchant');
      states.delivered = await event(merchant, 'delivered', 1);
      states.dead = await event(merchant, 'dead', 12);
      states.noEndpoint = await event(merchant, 'no_endpoint');
      states.retrying = await event(merchant, 'pending', 2);
      states.queued = await event(merchant, 'pending', 0);
    });

    it("lists the merchant's events, newest first", async () => {
      const other = await createMerchantWithKey(app, 'Events Other Merchant');
      await event(other);

      const events = await listed(merchant);

      expect(events.map((item) => item.id)).toEqual([
        states.queued,
        states.retrying,
        states.noEndpoint,
        states.dead,
        states.delivered,
      ]);
    });

    it('failing: dead, no endpoint, and pending ones that have failed; not queued or delivered', async () => {
      const failing = await listed(merchant, '?status=failing');

      expect(failing.map((item) => item.id).sort()).toEqual(
        [states.dead, states.noEndpoint, states.retrying].sort(),
      );
      expect(failing.find((item) => item.id === states.dead)).toMatchObject({
        status: 'dead',
        attempts: 12,
        last_error: 'HTTP 503',
        next_attempt_at: null,
      });
      expect(failing.find((item) => item.id === states.retrying)?.next_attempt_at).not.toBeNull();
    });

    it('filters by one status', async () => {
      expect((await listed(merchant, '?status=dead')).map((item) => item.id)).toEqual([
        states.dead,
      ]);
    });

    it('pages through events sharing one timestamp, each exactly once, keeping the filter', async () => {
      const owner = await createMerchantWithKey(app, 'Events Paging Merchant');
      const dead = new Set<string>();
      for (let index = 0; index < 10; index += 1) {
        // Delivered ones among them: a later page that lost the filter would show them.
        if (index % 3 === 0) await event(owner, 'delivered', 1);
        else dead.add(await event(owner, 'dead', 12));
      }
      await prisma.outboxEvent.updateMany({
        where: { merchantId: owner.id },
        data: { createdAt: new Date('2026-12-03T12:00:00.000Z') },
      });

      const seen: string[] = [];
      let query = '?status=failing&limit=3';
      for (;;) {
        const page = (await api(owner).list(query).expect(200)).body as Page<WebhookEventResponse>;
        seen.push(...page.data.map((item) => item.id));
        if (page.next_cursor === null) break;
        query = `?status=failing&limit=3&cursor=${page.next_cursor}`;
      }

      expect(seen).toHaveLength(dead.size);
      expect(new Set(seen)).toEqual(dead);
    });

    it('answers 400 for an unknown status', async () => {
      await api(merchant).list('?status=lost').expect(400);
    });
  });

  describe('GET /v1/outbox/events/:id', () => {
    it('shows one event with its 10 latest delivery attempts, newest first', async () => {
      const merchant = await createMerchantWithKey(app, 'Event Detail Merchant');
      const id = await event(merchant, 'dead', 12);
      const start = Date.parse('2026-12-03T12:00:00.000Z');
      await prisma.webhookDelivery.createMany({
        data: Array.from({ length: 12 }, (_, index) => ({
          outboxEventId: id.slice('evt_'.length),
          attempt: index + 1,
          url: 'https://shop.example/hooks',
          statusCode: 503,
          error: 'HTTP 503',
          durationMs: 80,
          createdAt: new Date(start + index * 60_000),
        })),
      });

      const shown = (await api(merchant).get(id).expect(200)).body as WebhookEventResponse;

      expect(shown).toMatchObject({ id, object: 'event', type: 'payment.succeeded' });
      expect(shown.deliveries.map((delivery) => delivery.attempt)).toEqual([
        12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
      ]);
    });

    it("answers 404 for another merchant's event, an unknown id or a malformed one", async () => {
      const owner = await createMerchantWithKey(app, 'Event Owner Merchant');
      const stranger = await createMerchantWithKey(app, 'Event Stranger Merchant');
      const id = await event(owner);

      for (const target of [id, `evt_${randomUUID()}`, 'not-an-event']) {
        const response = await api(stranger).get(target).expect(404);
        expect(response.body).toMatchObject({ error: { code: 'event_not_found' } });
      }
    });
  });

  describe('POST /v1/merchant/webhook-endpoint/test', () => {
    it('answers 404 while the merchant has no endpoint', async () => {
      const merchant = await createMerchantWithKey(app, 'Test Event No Endpoint Merchant');
      const response = await api(merchant).sendTest().expect(404);
      expect(response.body).toMatchObject({ error: { code: 'webhook_endpoint_not_found' } });
    });

    it('queues a signed webhook.test event that is delivered like any other', async () => {
      const merchant = await createMerchantWithKey(app, 'Test Event Merchant');
      const endpoint = (
        await request(app.getHttpServer())
          .put('/v1/merchant/webhook-endpoint')
          .set('Authorization', `Bearer ${merchant.key}`)
          .send({ url: `http://127.0.0.1:${receiver.port}/hooks` })
          .expect(200)
      ).body as WebhookEndpointResponse;

      const queued = (await api(merchant).sendTest().expect(202)).body as WebhookEventResponse;
      expect(queued).toMatchObject({
        object: 'event',
        type: 'webhook.test',
        payment_id: null,
        status: 'pending',
      });

      // Other files' events belong to merchants without a reachable endpoint: finish them first,
      // so this dispatcher sends only the test event.
      await prisma.$executeRaw`
        UPDATE outbox_events SET status = 'no_endpoint', finished_at = now()
        WHERE status = 'pending' AND id <> ${queued.id.slice('evt_'.length)}::uuid`;
      while ((await app.get(OutboxDispatcher).runOnce()) > 0) {
        // keep claiming
      }

      expect(receiver.received).toHaveLength(1);
      const [delivery] = receiver.received;
      const body = JSON.parse(delivery?.body ?? '{}') as WebhookEventBody;
      expect(body).toMatchObject({ id: queued.id, type: 'webhook.test' });
      const signature = delivery?.headers['birr-rail-signature'];
      expect(
        verifyTimestamped(
          endpoint.secret ?? '',
          typeof signature === 'string' ? signature : '',
          Buffer.from(delivery?.body ?? ''),
          Math.floor(Date.now() / 1000),
        ),
      ).toBe(true);
      const after = (await api(merchant).get(queued.id).expect(200)).body as WebhookEventResponse;
      expect(after.status).toBe('delivered');
      expect(after.deliveries).toEqual([expect.objectContaining({ status_code: 200 })]);
    });
  });
});
