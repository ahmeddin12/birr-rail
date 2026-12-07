import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  SANDBOX_SIGNATURE_HEADER,
  type SandboxWebhookEvent,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import { JobScheduler } from '../src/jobs/job-scheduler.js';
import { type WorkContext, workContext } from '../src/logging/work-context.js';
import { OutboxDispatcher } from '../src/outbox/outbox-dispatcher.js';
import { OutboxQueueService } from '../src/outbox/outbox-queue.service.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WebhookProcessor } from '../src/webhooks/webhook-processor.service.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey, insertPayment } from './support/fixtures.js';

const REQUEST_ID = /^req_[0-9a-f-]{36}$/;

describe('One id follows the work, from request to queue to worker', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let env: Env;
  let merchant: TestMerchant;

  const createPayment = async () => {
    const response = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050 })
      .expect(201);
    return {
      paymentId: (response.body as PaymentResponse).id,
      requestId: response.headers['request-id'] as string,
    };
  };

  const eventOf = (paymentId: string, type: string) =>
    prisma.outboxEvent.findFirstOrThrow({ where: { paymentId, type } });

  /** Runs the context-reading spy's target, recording the context it was called in. */
  const contextsSeenBy = <T extends object>(target: T, method: keyof T & string) => {
    const seen: (WorkContext | undefined)[] = [];
    const original = (target[method] as (...args: unknown[]) => unknown).bind(target);
    vi.spyOn(target, method as never).mockImplementation(((...args: unknown[]) => {
      seen.push(workContext() === undefined ? undefined : { ...workContext() });
      return original(...args);
    }) as never);
    return seen;
  };

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    env = app.get(ENV);
    merchant = await createMerchantWithKey(app, 'Correlation Merchant');
    // Other files' leftovers would be drained along with this file's events: finish them.
    await prisma.$executeRaw`
      UPDATE outbox_events SET status = 'no_endpoint', finished_at = now()
      WHERE status = 'pending'`;
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a payment’s announcement carries the id of the request that created it', async () => {
    const { paymentId, requestId } = await createPayment();

    expect(requestId).toMatch(REQUEST_ID);
    expect((await eventOf(paymentId, 'payment.pending')).requestId).toBe(requestId);
  });

  it('a provider webhook’s id goes through the worker to the announcement it causes', async () => {
    const { paymentId } = await createPayment();
    await prisma.sandboxCharge.update({
      where: { txRef: paymentId },
      data: { status: 'succeeded' },
    });
    const event: SandboxWebhookEvent = {
      id: `sbx_evt_${randomUUID()}`,
      type: 'charge.succeeded',
      created_at: new Date().toISOString(),
      data: { tx_ref: paymentId, status: 'succeeded' },
    };
    const { body, signature } = signSandboxWebhook(event, env.BIRRRAIL_SANDBOX_WEBHOOK_SECRET);
    const delivered = await request(baseUrl)
      .post('/v1/webhooks/sandbox')
      .set('Content-Type', 'application/json')
      .set(SANDBOX_SIGNATURE_HEADER, signature)
      .send(body)
      .expect(200);
    const webhookRequestId = delivered.headers['request-id'] as string;

    const stored = await prisma.providerWebhookEvent.findUniqueOrThrow({
      where: { provider_providerEventId: { provider: 'sandbox', providerEventId: event.id } },
    });
    expect(stored.requestId).toBe(webhookRequestId);

    const seenByProcessor = contextsSeenBy(app.get(WebhookProcessor), 'process');
    const worker = app.get(WebhookWorker);
    while ((await worker.runOnce()) > 0) {
      // drain
    }

    // The worker handled the event in the webhook request's context, and named the payment.
    expect(seenByProcessor).toContainEqual({ requestId: webhookRequestId });
    // The announcement written during that handling carries the webhook request's id on.
    const succeeded = await eventOf(paymentId, 'payment.succeeded');
    expect(succeeded.requestId).toBe(webhookRequestId);

    // And the dispatcher delivers it in that same context, with the payment named.
    const seenByDispatcher = contextsSeenBy(app.get(OutboxQueueService), 'finish');
    const dispatcher = app.get(OutboxDispatcher);
    while ((await dispatcher.runOnce()) > 0) {
      // drain
    }
    expect(seenByDispatcher).toContainEqual({ requestId: webhookRequestId, paymentId });
  });

  it('a scheduled job’s run gives its log lines, and the events it writes, its own id', async () => {
    const payment = await insertPayment(app, merchant.id, 'pending');
    const seen: (WorkContext | undefined)[] = [];
    const name = `correlation-probe-${randomUUID().slice(0, 8)}`;
    const scheduler = new JobScheduler(
      prisma,
      [
        {
          name,
          everySeconds: 3_600,
          leaseSeconds: 60,
          run: async () => {
            seen.push(workContext() === undefined ? undefined : { ...workContext() });
            await app.get(PaymentsService).transition(payment.id, 'failed', 'test');
            return 'done';
          },
        },
      ],
      env,
      { report: () => undefined, flush: () => Promise.resolve() },
    );

    expect(await scheduler.runDue()).toBe(1);

    const [context] = seen;
    expect(context?.requestId).toMatch(new RegExp(`^job_${name}_[0-9a-f-]{36}$`));
    expect((await eventOf(payment.id, 'payment.failed')).requestId).toBe(context?.requestId);
  });
});
