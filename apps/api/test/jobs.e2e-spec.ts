import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type PaymentProvider,
  ProviderUnavailableError,
  SANDBOX_SIGNATURE_HEADER,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import { type INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import { ExpirePaymentsJob } from '../src/jobs/expire-payments.job.js';
import { JobScheduler, type ScheduledJob } from '../src/jobs/job-scheduler.js';
import { ResolveStuckPaymentsJob } from '../src/jobs/resolve-stuck-payments.job.js';
import { SettlePendingRefundsJob } from '../src/jobs/settle-pending-refunds.job.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import type { RefundResponse } from '../src/refunds/refund.response.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);

describe('Scheduled jobs', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;
  let merchant: TestMerchant;
  let env: Env;

  const createPayment = async (body: object = {}) => {
    const response = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${merchant.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050, ...body });
    return response;
  };

  /** A pending sandbox payment whose checkout time has already run out. */
  const overduePayment = async () => {
    const { id } = (await createPayment()).body as PaymentResponse;
    await prisma.$executeRaw`
      UPDATE payments SET expires_at = now() - interval '1 minute' WHERE id = ${id}::uuid`;
    return id;
  };

  const setCharge = (txRef: string, status: 'pending' | 'succeeded' | 'failed') =>
    prisma.sandboxCharge.update({ where: { txRef }, data: { status } });

  const stateOf = async (id: string) => {
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        events: {
          select: { fromStatus: true, toStatus: true, reason: true },
          orderBy: { version: 'asc' },
        },
        ledgerEntries: { select: { postingKey: true } },
      },
    });
    return {
      status: payment.status,
      changes: payment.events.map((event) => `${event.fromStatus}->${event.toStatus}`),
      reasons: payment.events.map((event) => event.reason),
      captures: new Set(payment.ledgerEntries.map((entry) => entry.postingKey)).size,
    };
  };

  beforeAll(async () => {
    app = await bootApp({ envOverrides: { BIRRRAIL_STUCK_AFTER_SECONDS: '60' } });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
    env = app.get<Env>(ENV);
    merchant = await createMerchantWithKey(app, 'Jobs Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('JobScheduler', () => {
    const countingJob = (name = `test-job-${randomUUID()}`) => {
      const job = {
        name,
        everySeconds: 60,
        leaseSeconds: 30,
        runs: 0,
        run: () => {
          job.runs += 1;
          return Promise.resolve(`run ${job.runs}`);
        },
      };
      return job;
    };
    const noReporter = { report: () => undefined, flush: () => Promise.resolve() };
    const schedulerFor = (jobs: ScheduledJob[]) => new JobScheduler(prisma, jobs, env, noReporter);

    it.each(rounds)(
      'round %i: of 10 workers claiming a job at once, exactly one gets it',
      async () => {
        const scheduler = app.get(JobScheduler);
        const name = `race-${randomUUID()}`;

        const claims = await Promise.all(
          Array.from({ length: 10 }, () => scheduler.tryAcquire(name, 30)),
        );

        expect(claims.filter(Boolean)).toHaveLength(1);
      },
    );

    it('runs a due job once, then not again until it is due', async () => {
      const job = countingJob();
      const scheduler = schedulerFor([job]);

      expect(await scheduler.runDue()).toBe(1);
      expect(await scheduler.runDue()).toBe(0);
      expect(job.runs).toBe(1);
      const lease = await prisma.jobLease.findUniqueOrThrow({ where: { name: job.name } });
      expect(lease.lastResult).toBe('run 1');
      expect(lease.lockedUntil.getTime()).toBeGreaterThan(Date.now() + 50_000);

      await prisma.jobLease.update({
        where: { name: job.name },
        data: { lockedUntil: new Date(0) },
      });
      expect(await scheduler.runDue()).toBe(1);
      expect(job.runs).toBe(2);
    });

    it.each(rounds)('round %i: two workers checking at once run a due job once', async () => {
      const job = countingJob();

      await Promise.all([schedulerFor([job]).runDue(), schedulerFor([job]).runDue()]);

      expect(job.runs).toBe(1);
    });

    it('records a failed run and still schedules the next one', async () => {
      const job = { ...countingJob(), run: () => Promise.reject(new Error('boom')) };

      await schedulerFor([job]).runDue();

      const lease = await prisma.jobLease.findUniqueOrThrow({ where: { name: job.name } });
      expect(lease.lastResult).toBe('failed: Error: boom');
      expect(lease.lockedUntil.getTime()).toBeGreaterThan(Date.now() + 50_000);
    });

    it('a job held by a worker that died runs again once its lease runs out', async () => {
      const job = countingJob();
      const scheduler = schedulerFor([job]);
      expect(await scheduler.tryAcquire(job.name, 30)).toBe(true); // ...and that worker dies.

      expect(await scheduler.runDue()).toBe(0);
      await prisma.jobLease.update({
        where: { name: job.name },
        data: { lockedUntil: new Date(0) },
      });
      expect(await scheduler.runDue()).toBe(1);
    });
  });

  describe('expire-payments', () => {
    const runJob = () => app.get(ExpirePaymentsJob).run();

    it('expires an overdue payment the provider still has as pending', async () => {
      const id = await overduePayment();

      await runJob();

      expect(await stateOf(id)).toMatchObject({ status: 'expired', captures: 0 });
      expect(
        await prisma.outboxEvent.count({ where: { paymentId: id, type: 'payment.expired' } }),
      ).toBe(1);
    });

    it('applies a success instead when the customer paid but the webhook never came', async () => {
      const id = await overduePayment();
      await setCharge(id, 'succeeded');

      await runJob();

      expect(await stateOf(id)).toMatchObject({
        status: 'succeeded',
        reasons: ['provider_checkout_created', 'expiry_check:paid_at_provider'],
        captures: 1,
      });
    });

    it('marks it failed when the provider says it failed', async () => {
      const id = await overduePayment();
      await setCharge(id, 'failed');

      await runJob();

      expect((await stateOf(id)).status).toBe('failed');
    });

    it('never expires on a guess: no answer from the provider leaves it pending', async () => {
      const id = await overduePayment();
      vi.spyOn(sandbox, 'verifyPayment').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'outage'),
      );

      await runJob();

      expect((await stateOf(id)).status).toBe('pending');
    });

    it('leaves it pending when the provider record does not match', async () => {
      const id = await overduePayment();
      await prisma.sandboxCharge.update({ where: { txRef: id }, data: { amountMinor: 1n } });

      await runJob();

      expect((await stateOf(id)).status).toBe('pending');
    });

    it('does not touch a payment whose time has not run out', async () => {
      const { id } = (await createPayment()).body as PaymentResponse;

      await runJob();

      expect((await stateOf(id)).status).toBe('pending');
    });

    it.each(rounds)(
      'round %i: the expiry job racing a late success webhook ends in one success, posted once',
      async () => {
        const id = await overduePayment();
        await setCharge(id, 'succeeded');
        const { body, signature } = signSandboxWebhook(
          {
            id: `sbx_evt_${randomUUID()}`,
            type: 'charge.succeeded',
            created_at: new Date().toISOString(),
            data: { tx_ref: id, status: 'succeeded' },
          },
          env.BIRRRAIL_SANDBOX_WEBHOOK_SECRET,
        );
        await request(baseUrl)
          .post('/v1/webhooks/sandbox')
          .set('Content-Type', 'application/json')
          .set(SANDBOX_SIGNATURE_HEADER, signature)
          .send(body)
          .expect(200);

        await Promise.all([runJob(), app.get(WebhookWorker).runOnce(), runJob()]);

        expect(await stateOf(id)).toMatchObject({
          status: 'succeeded',
          changes: ['created->pending', 'pending->succeeded'],
          captures: 1,
        });
      },
    );
  });

  describe('resolve-stuck-payments', () => {
    const runJob = () => app.get(ResolveStuckPaymentsJob).run();

    /** A payment left as created by an unknown provider outcome, made old enough to resolve. */
    const stuckPayment = async (atProvider: 'none' | 'pending' | 'succeeded' | 'failed') => {
      const response = await createPayment({ metadata: { sandbox_behavior: 'unavailable' } });
      expect(response.status).toBe(502);
      const id = (response.body as { error: { details: { payment_id: string } } }).error.details
        .payment_id;
      if (atProvider !== 'none') {
        await prisma.sandboxCharge.create({
          data: { txRef: id, amountMinor: 45_050n, status: atProvider, behavior: 'succeed' },
        });
      }
      await prisma.$executeRaw`
        UPDATE payments SET created_at = now() - interval '2 minutes' WHERE id = ${id}::uuid`;
      return id;
    };

    it('fails a payment the provider never received', async () => {
      const id = await stuckPayment('none');
      await runJob();
      expect(await stateOf(id)).toMatchObject({
        status: 'failed',
        reasons: ['stuck:not_at_provider'],
      });
    });

    it('moves it to pending when the provider has it waiting for the customer', async () => {
      const id = await stuckPayment('pending');
      await runJob();
      expect((await stateOf(id)).status).toBe('pending');
    });

    it('applies a success through pending, in one go, when the customer paid', async () => {
      const id = await stuckPayment('succeeded');
      await runJob();
      expect(await stateOf(id)).toMatchObject({
        status: 'succeeded',
        changes: ['created->pending', 'pending->succeeded'],
        captures: 1,
      });
    });

    it('fails it when the provider says it failed', async () => {
      const id = await stuckPayment('failed');
      await runJob();
      expect((await stateOf(id)).status).toBe('failed');
    });

    it('leaves it alone when the provider cannot answer, or while it is still recent', async () => {
      const id = await stuckPayment('none');
      vi.spyOn(sandbox, 'verifyPayment').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'outage'),
      );
      await runJob();
      expect((await stateOf(id)).status).toBe('created');

      vi.restoreAllMocks();
      const recent = (
        (await createPayment({ metadata: { sandbox_behavior: 'unavailable' } })).body as {
          error: { details: { payment_id: string } };
        }
      ).error.details.payment_id;
      await runJob();
      expect((await stateOf(recent)).status).toBe('created');
    });
  });

  describe('settle-pending-refunds', () => {
    const runJob = () => app.get(SettlePendingRefundsJob).run();

    /** A succeeded payment with a refund whose provider answer never came. */
    const pendingRefund = async (amountMinor = 45_050) => {
      const { id } = (await createPayment()).body as PaymentResponse;
      await setCharge(id, 'succeeded');
      await app.get(PaymentsService).transition(id, 'succeeded', 'test');
      vi.spyOn(sandbox, 'refund').mockResolvedValueOnce({ kind: 'pending', providerRef: null });
      const response = await request(baseUrl)
        .post(`/v1/payments/${id}/refunds`)
        .set('Authorization', `Bearer ${merchant.key}`)
        .set('Idempotency-Key', randomUUID())
        .send({ amount_minor: amountMinor })
        .expect(201);
      const refund = response.body as RefundResponse;
      expect(refund.status).toBe('pending');
      return { paymentId: id, refundId: refund.id };
    };

    const refundStatus = async (id: string) =>
      (await prisma.refund.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;

    it('settles a refund the provider completed, posting it and finishing the payment', async () => {
      const { paymentId, refundId } = await pendingRefund(45_050);
      await prisma.sandboxRefund.create({
        data: { refundId, txRef: paymentId, amountMinor: 45_050n },
      });

      await runJob();

      expect(await refundStatus(refundId)).toBe('succeeded');
      expect((await stateOf(paymentId)).status).toBe('refunded');
      expect(
        await prisma.ledgerEntry.count({
          where: { refundId, postingKey: `refund:${refundId}:succeeded` },
        }),
      ).toBe(2);
    });

    it('waits while the refund is recent and unknown to the provider, then fails it', async () => {
      const { refundId } = await pendingRefund(1_000);

      await runJob();
      expect(await refundStatus(refundId)).toBe('pending');

      await prisma.$executeRaw`
        UPDATE refunds SET created_at = now() - interval '2 minutes' WHERE id = ${refundId}::uuid`;
      await runJob();
      expect(await refundStatus(refundId)).toBe('failed');
    });

    it('does not apply a provider refund of a different amount', async () => {
      const error = vi.spyOn(Logger.prototype, 'error');
      const { paymentId, refundId } = await pendingRefund(1_000);
      await prisma.sandboxRefund.create({
        data: { refundId, txRef: paymentId, amountMinor: 999n },
      });

      await runJob();

      expect(await refundStatus(refundId)).toBe('pending');
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ refundId, expected: 1_000, reported: 999 }),
        'Provider refunded a different amount; not applied',
      );
    });

    it('leaves it pending when the provider cannot answer', async () => {
      const { refundId } = await pendingRefund(1_000);
      vi.spyOn(sandbox, 'verifyRefund').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'outage'),
      );
      await prisma.$executeRaw`
        UPDATE refunds SET created_at = now() - interval '2 minutes' WHERE id = ${refundId}::uuid`;

      await runJob();

      expect(await refundStatus(refundId)).toBe('pending');
    });
  });
});
