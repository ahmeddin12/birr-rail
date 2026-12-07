import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type PaymentProvider,
  ProviderUnavailableError,
  SANDBOX_SIGNATURE_HEADER,
  type SandboxChargeStatus,
  type SandboxWebhookEvent,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import { type INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import type { ClaimedEvent } from '../src/webhooks/webhook-queue.service.js';
import { WebhookQueueService } from '../src/webhooks/webhook-queue.service.js';
import { WebhookProcessor } from '../src/webhooks/webhook-processor.service.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey, insertPayment } from './support/fixtures.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);

describe('Webhook processing', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let secret: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;
  let worker: WebhookWorker;
  let merchant: TestMerchant;

  /** A pending sandbox payment, created through the API like a merchant would. */
  const createPayment = async (amountMinor = 45_050): Promise<string> => {
    const response = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: amountMinor })
      .expect(201);
    return (response.body as PaymentResponse).id;
  };

  /** What the customer did on the Sandbox's side. Step 4's checkout page does this for real. */
  const settleCharge = (txRef: string, status: SandboxChargeStatus) =>
    prisma.sandboxCharge.update({ where: { txRef }, data: { status } });

  const chargeEvent = (
    txRef: string,
    claimed: SandboxChargeStatus = 'succeeded',
    overrides: Partial<SandboxWebhookEvent> = {},
  ): SandboxWebhookEvent => ({
    id: `sbx_evt_${randomUUID()}`,
    type: claimed === 'failed' ? 'charge.failed' : 'charge.succeeded',
    created_at: new Date().toISOString(),
    data: { tx_ref: txRef, status: claimed },
    ...overrides,
  });

  const deliver = async (event: SandboxWebhookEvent) => {
    const { body, signature } = signSandboxWebhook(event, secret);
    await request(baseUrl)
      .post('/v1/webhooks/sandbox')
      .set('Content-Type', 'application/json')
      .set(SANDBOX_SIGNATURE_HEADER, signature)
      .send(body)
      .expect(200);
  };

  /** Runs the worker until nothing is due. Events backing off after a failure are not due. */
  const drain = async () => {
    while ((await worker.runOnce()) > 0) {
      // keep claiming
    }
  };

  const eventRow = (providerEventId: string) =>
    prisma.providerWebhookEvent.findUniqueOrThrow({
      where: { provider_providerEventId: { provider: 'sandbox', providerEventId } },
    });

  const paymentState = async (paymentId: string) => {
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: {
        status: true,
        // Ordered explicitly: without ORDER BY, Postgres may return rows in any order.
        events: {
          select: { fromStatus: true, toStatus: true, reason: true },
          orderBy: { version: 'asc' },
        },
      },
    });
    return { status: payment.status, events: payment.events };
  };

  /** Makes an event due again now, as if its backoff or lease had run out. */
  const makeDue = (providerEventId: string) => prisma.$executeRaw`
    UPDATE provider_webhook_events
    SET available_at = now(), locked_until = CASE WHEN locked_until IS NULL THEN NULL ELSE now() END
    WHERE provider = 'sandbox' AND provider_event_id = ${providerEventId}`;

  /** The worker's view of a stored event, without claiming it. */
  const asClaimed = async (providerEventId: string): Promise<ClaimedEvent> => {
    const row = await eventRow(providerEventId);
    return {
      id: row.id,
      provider: row.provider,
      providerEventId: row.providerEventId,
      eventType: row.eventType,
      txRef: row.txRef,
      attempts: row.attempts,
      requestId: row.requestId,
    };
  };

  const verifyCallsFor = (spy: { mock: { calls: unknown[][] } }, paymentId: string) =>
    spy.mock.calls.filter(([txRef]) => txRef === paymentId).length;

  beforeAll(async () => {
    app = await bootApp({ envOverrides: { BIRRRAIL_WORKER_POLL_MS: '50' } });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    secret = app.get<Env>(ENV).BIRRRAIL_SANDBOX_WEBHOOK_SECRET;
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
    worker = app.get(WebhookWorker);
    merchant = await createMerchantWithKey(app, 'Webhook Processing Merchant');
    // Events left by other test files are processed now, so they cannot interfere later.
    await drain();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('the provider decides, not the webhook', () => {
    it('applies the status the provider reports and records which event did it', async () => {
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);

      await drain();

      const row = await eventRow(event.id);
      expect(row).toMatchObject({
        status: 'processed',
        outcome: 'applied',
        attempts: 1,
        lockedUntil: null,
        lastError: null,
      });
      expect(row.processedAt).toBeInstanceOf(Date);
      expect(await paymentState(paymentId)).toEqual({
        status: 'succeeded',
        events: [
          { fromStatus: 'created', toStatus: 'pending', reason: 'provider_checkout_created' },
          { fromStatus: 'pending', toStatus: 'succeeded', reason: `webhook:sandbox:${row.id}` },
        ],
      });
    });

    it('marks the payment failed when the provider reports a failure', async () => {
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'failed');
      await deliver(chargeEvent(paymentId, 'failed'));

      await drain();

      expect((await paymentState(paymentId)).status).toBe('failed');
    });

    it('does not trust a validly signed webhook claiming success while the provider says pending', async () => {
      const paymentId = await createPayment();
      const event = chargeEvent(paymentId, 'succeeded');
      await deliver(event);

      await drain();

      expect((await eventRow(event.id)).outcome).toBe('still_pending');
      expect((await paymentState(paymentId)).status).toBe('pending');
    });

    it('follows the provider even when the webhook claims the opposite', async () => {
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      await deliver(chargeEvent(paymentId, 'failed'));

      await drain();

      expect((await paymentState(paymentId)).status).toBe('succeeded');
    });

    it('never applies a provider answer whose amount differs from the payment', async () => {
      const error = vi.spyOn(Logger.prototype, 'error');
      const paymentId = await createPayment(45_050);
      await prisma.sandboxCharge.update({
        where: { txRef: paymentId },
        data: { status: 'succeeded', amountMinor: 100n },
      });
      const event = chargeEvent(paymentId);
      await deliver(event);

      await drain();

      expect((await eventRow(event.id)).outcome).toBe('verification_mismatch');
      expect((await paymentState(paymentId)).status).toBe('pending');
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentId,
          expected: { amountMinor: 45_050, currency: 'ETB' },
          reported: expect.objectContaining({ amountMinor: 100 }) as object,
        }),
        'Provider record does not match the payment; not applied',
      );
    });

    it('refuses an answer the provider marks as live money', async () => {
      const paymentId = await createPayment();
      vi.spyOn(sandbox, 'verifyPayment').mockResolvedValue({
        kind: 'found',
        txRef: paymentId,
        status: 'succeeded',
        amountMinor: 45_050,
        currency: 'ETB',
        live: true,
      });
      const event = chargeEvent(paymentId);
      await deliver(event);

      await drain();

      expect((await eventRow(event.id)).outcome).toBe('live_mode_refused');
      expect((await paymentState(paymentId)).status).toBe('pending');
    });

    it.each<[string, () => Promise<string>, string]>([
      [
        'an id that is no payment of ours',
        () => Promise.resolve(randomUUID()),
        'payment_not_found',
      ],
      [
        'a reference that is not even a UUID',
        () => Promise.resolve('order-1042'),
        'payment_not_found',
      ],
      [
        "another provider's payment",
        async () => (await insertPayment(app, merchant.id, 'pending', 'mock')).id,
        'payment_not_found',
      ],
      [
        'a payment the provider never heard of',
        async () => (await insertPayment(app, merchant.id, 'pending', 'sandbox')).id,
        'provider_not_found',
      ],
    ])('finishes an event naming %s without retrying', async (_case, txRefFor, outcome) => {
      const event = chargeEvent(await txRefFor());
      await deliver(event);

      await drain();

      expect(await eventRow(event.id)).toMatchObject({ status: 'processed', outcome, attempts: 1 });
    });
  });

  describe('duplicates', () => {
    // The Phase 3 headline. Ten deliveries of one event race ten workers; exactly one status
    // change may result, and the provider is asked once. 20 rounds: a race lost only
    // sometimes still fails.
    it.each(rounds)(
      'round %i: 10 identical deliveries racing 10 workers change the payment once',
      async () => {
        const verify = vi.spyOn(sandbox, 'verifyPayment');
        const paymentId = await createPayment();
        await settleCharge(paymentId, 'succeeded');
        const event = chargeEvent(paymentId);

        await Promise.all([
          ...Array.from({ length: 10 }, () => deliver(event)),
          ...Array.from({ length: 10 }, () => worker.runOnce()),
        ]);
        await drain();

        const state = await paymentState(paymentId);
        expect(state.status).toBe('succeeded');
        expect(state.events.filter((change) => change.toStatus === 'succeeded')).toHaveLength(1);
        expect(await eventRow(event.id)).toMatchObject({ outcome: 'applied', attempts: 1 });
        expect(verifyCallsFor(verify, paymentId)).toBe(1);
      },
    );

    // The claim itself: the event is already stored and ten workers ask for work at the same
    // moment. Without row locks in claim(), several of them would take it.
    it.each(rounds)('round %i: 10 workers claiming at once take a due event once', async () => {
      await drain();
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);
      const queue = app.get(WebhookQueueService);

      const batches = await Promise.all(Array.from({ length: 10 }, () => queue.claim(10)));

      const claims = batches.flat().filter((claimed) => claimed.providerEventId === event.id);
      expect(claims).toHaveLength(1);
      const [claim] = claims;
      if (claim === undefined) throw new Error('unreachable');
      expect(await app.get(WebhookProcessor).process(claim)).toBe('applied');
    });

    // What SKIP LOCKED normally prevents: several workers inside the same event at once, e.g.
    // after a lease ran out mid-call. The lock in the record phase must still let one win.
    it.each(rounds)(
      'round %i: 10 workers processing the same event at once apply it once',
      async () => {
        const paymentId = await createPayment();
        await settleCharge(paymentId, 'succeeded');
        const event = chargeEvent(paymentId);
        await deliver(event);
        const claimed = await asClaimed(event.id);
        const processor = app.get(WebhookProcessor);

        const outcomes = await Promise.all(
          Array.from({ length: 10 }, () => processor.process(claimed)),
        );

        expect(outcomes.filter((outcome) => outcome === 'applied')).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === 'already_processed')).toHaveLength(9);
        const state = await paymentState(paymentId);
        expect(state.events.filter((change) => change.toStatus === 'succeeded')).toHaveLength(1);
        expect((await eventRow(event.id)).outcome).toBe('applied');
      },
    );
  });

  describe('out-of-order events', () => {
    it('a late failure event, arriving after the success, changes nothing', async () => {
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const success = chargeEvent(paymentId, 'succeeded');
      const lateFailure = chargeEvent(paymentId, 'failed', {
        created_at: new Date(Date.now() - 60_000).toISOString(),
      });

      await deliver(success);
      await drain();
      await deliver(lateFailure);
      await drain();

      expect((await eventRow(lateFailure.id)).outcome).toBe('unchanged');
      const state = await paymentState(paymentId);
      expect(state.status).toBe('succeeded');
      expect(state.events).toHaveLength(2);
    });

    it.each(rounds)(
      'round %i: a success and a stale failure processed at the same time end in one success',
      async () => {
        const paymentId = await createPayment();
        await settleCharge(paymentId, 'succeeded');
        const events = [chargeEvent(paymentId, 'failed'), chargeEvent(paymentId, 'succeeded')];

        await Promise.all([
          ...events.map((event) => deliver(event)),
          ...Array.from({ length: 4 }, () => worker.runOnce()),
        ]);
        await drain();

        const state = await paymentState(paymentId);
        expect(state.status).toBe('succeeded');
        expect(state.events.map((change) => change.toStatus)).toEqual(['pending', 'succeeded']);
        const outcomes = await Promise.all(
          events.map(async (event) => (await eventRow(event.id)).outcome),
        );
        expect(outcomes.sort()).toEqual(['applied', 'unchanged']);
      },
    );

    it('does not revive an expired payment the provider says was paid, and flags it', async () => {
      const error = vi.spyOn(Logger.prototype, 'error');
      const payment = await insertPayment(app, merchant.id, 'expired', 'sandbox');
      await prisma.sandboxCharge.create({
        data: { txRef: payment.id, amountMinor: 45_050n, status: 'succeeded', behavior: 'succeed' },
      });
      const event = chargeEvent(payment.id);
      await deliver(event);

      await drain();

      expect((await eventRow(event.id)).outcome).toBe('ignored_illegal_transition');
      expect(await paymentState(payment.id)).toEqual({ status: 'expired', events: [] });
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ paymentId: payment.id, providerStatus: 'succeeded' }),
        'Provider reports a status the payment can no longer reach; needs reconciliation',
      );
    });
  });

  describe('crash safety', () => {
    it('a crash after the status change but before the commit leaves nothing behind', async () => {
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);
      const payments = app.get(PaymentsService);
      const original = payments.transitionWithin.bind(payments);
      vi.spyOn(payments, 'transitionWithin').mockImplementationOnce(async (...args) => {
        await original(...args); // The status change and its history row are written...
        throw new Error('simulated crash before commit'); // ...and the process dies here.
      });

      await drain();

      // Rolled back: no status change, no event row, and the webhook is queued for a retry.
      expect(await paymentState(paymentId)).toMatchObject({ status: 'pending' });
      expect((await paymentState(paymentId)).events).toHaveLength(1);
      const failed = await eventRow(event.id);
      expect(failed).toMatchObject({ status: 'received', attempts: 1, lockedUntil: null });
      expect(failed.lastError).toContain('simulated crash before commit');
      expect(failed.availableAt.getTime()).toBeGreaterThan(Date.now());

      await makeDue(event.id);
      await drain();

      expect(await eventRow(event.id)).toMatchObject({ outcome: 'applied', attempts: 2 });
      const state = await paymentState(paymentId);
      expect(state.events.filter((change) => change.toStatus === 'succeeded')).toHaveLength(1);
    });

    it('an event held by a worker that died is picked up again once its lease runs out', async () => {
      await drain();
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);
      const queue = app.get(WebhookQueueService);

      const [abandoned] = await queue.claim(1); // This worker "dies" holding the event.
      expect(abandoned?.providerEventId).toBe(event.id);
      expect(await worker.runOnce()).toBe(0); // Its lease still protects the event.

      await makeDue(event.id); // The lease runs out.
      await drain();

      expect(await eventRow(event.id)).toMatchObject({ outcome: 'applied', attempts: 2 });
      expect((await paymentState(paymentId)).status).toBe('succeeded');
    });

    it('a worker overtaken after its lease ran out cannot release the new holder', async () => {
      await drain();
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);
      const queue = app.get(WebhookQueueService);

      const [slow] = await queue.claim(1);
      await makeDue(event.id);
      const [current] = await queue.claim(1);
      expect([slow?.attempts, current?.attempts]).toEqual([1, 2]);
      if (slow === undefined || current === undefined) throw new Error('claims failed');

      expect(await queue.fail(slow, new Error('slow worker gave up'))).toBe('superseded');
      const row = await eventRow(event.id);
      expect(row).toMatchObject({ status: 'received', attempts: 2, lastError: null });
      expect(row.lockedUntil?.getTime()).toBeGreaterThan(Date.now());

      expect(await app.get(WebhookProcessor).process(current)).toBe('applied');
    });

    it('a finished event is never processed again', async () => {
      const verify = vi.spyOn(sandbox, 'verifyPayment');
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);
      await drain();

      await makeDue(event.id);
      await deliver(event); // A late redelivery of the same event.
      await drain();

      expect(verifyCallsFor(verify, paymentId)).toBe(1);
      expect((await paymentState(paymentId)).events).toHaveLength(2);
    });
  });

  describe('retries', () => {
    it('backs off and retries when the provider cannot answer, without touching the payment', async () => {
      vi.spyOn(sandbox, 'verifyPayment').mockRejectedValueOnce(
        new ProviderUnavailableError('sandbox', 'simulated outage'),
      );
      const paymentId = await createPayment();
      await settleCharge(paymentId, 'succeeded');
      const event = chargeEvent(paymentId);
      await deliver(event);

      const before = Date.now();
      await drain();

      const waiting = await eventRow(event.id);
      expect(waiting).toMatchObject({ status: 'received', attempts: 1, outcome: null });
      expect(waiting.lastError).toBe(
        'ProviderUnavailableError: sandbox unavailable: simulated outage',
      );
      // Attempt 1 backs off between 3 and 5 seconds.
      expect(waiting.availableAt.getTime()).toBeGreaterThanOrEqual(before + 2_000);
      expect((await paymentState(paymentId)).status).toBe('pending');

      await makeDue(event.id);
      await drain();

      expect(await eventRow(event.id)).toMatchObject({ outcome: 'applied', attempts: 2 });
    });

    it('marks the event dead after its last attempt, for a person to look at', async () => {
      const maxAttempts = app.get<Env>(ENV).BIRRRAIL_WEBHOOK_MAX_ATTEMPTS;
      vi.spyOn(sandbox, 'verifyPayment').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'down for good'),
      );
      const paymentId = await createPayment();
      const event = chargeEvent(paymentId);
      await deliver(event);

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        await makeDue(event.id);
        await drain();
      }

      const dead = await eventRow(event.id);
      expect(dead).toMatchObject({ status: 'dead', attempts: maxAttempts, outcome: null });
      expect(dead.processedAt).toBeInstanceOf(Date);
      await makeDue(event.id);
      expect(await worker.runOnce()).toBe(0);
      expect((await paymentState(paymentId)).status).toBe('pending');
    });
  });

  describe('the polling loop', () => {
    it('processes events as they arrive until stopped', async () => {
      worker.start();
      try {
        const paymentId = await createPayment();
        await settleCharge(paymentId, 'succeeded');
        await deliver(chargeEvent(paymentId));

        await vi.waitFor(
          async () => {
            expect((await paymentState(paymentId)).status).toBe('succeeded');
          },
          { timeout: 5_000, interval: 50 },
        );
      } finally {
        await worker.stop();
      }
    });
  });
});
