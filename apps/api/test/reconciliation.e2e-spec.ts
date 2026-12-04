import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  type PaymentProvider,
  ProviderUnavailableError,
  SANDBOX_SIGNATURE_HEADER,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { Page } from '../src/pagination/cursor.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentProviders } from '../src/providers/payment-providers.js';
import { ReconcileJob } from '../src/reconciliation/reconcile.job.js';
import type {
  ReconciliationItemResponse,
  ReconciliationRunResponse,
} from '../src/reconciliation/reconciliation.controller.js';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service.js';
import { WebhookWorker } from '../src/webhooks/webhook-worker.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);
const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;

describe('Reconciliation', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let sandbox: PaymentProvider;
  let reconciliation: ReconciliationService;
  let merchant: TestMerchant;
  let other: TestMerchant;

  const pendingPayment = async (owner = merchant) => {
    const response = await request(baseUrl)
      .post('/v1/payments')
      .set('Authorization', `Bearer ${owner.key}`)
      .set('Idempotency-Key', randomUUID())
      .send({ amount_minor: 45_050 })
      .expect(201);
    return (response.body as PaymentResponse).id;
  };

  const setCharge = (txRef: string, status: 'pending' | 'succeeded' | 'failed') =>
    prisma.sandboxCharge.update({ where: { txRef }, data: { status } });

  const transition = (id: string, to: 'succeeded' | 'expired') =>
    app.get(PaymentsService).transition(id, to, 'planted');

  /** A window around everything created from `since` until now. */
  const reconcileSince = (since: Date) =>
    reconciliation.run('sandbox', { from: since, to: new Date(Date.now() + 1_000) });

  const itemsOf = (runId: string, paymentId: string) =>
    prisma.reconciliationItem.findMany({
      where: { runId, paymentId },
      select: { kind: true, resolution: true, localStatus: true, providerStatus: true },
    });

  const get = (path: string, owner = merchant) =>
    request(baseUrl)
      .get(path)
      .set('Authorization', `Bearer ${owner.key}`)
      .then((r) => ({ status: r.status, body: r.body as unknown, error: errorOf(r) }));

  const runsPage = async (path: string) =>
    (await get(path)).body as Page<ReconciliationRunResponse>;

  const itemsPage = async (path: string, owner = merchant) =>
    (await get(path, owner)).body as Page<ReconciliationItemResponse>;

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    sandbox = app.get(PaymentProviders).get('sandbox');
    reconciliation = app.get(ReconciliationService);
    merchant = await createMerchantWithKey(app, 'Reconciliation Merchant');
    other = await createMerchantWithKey(app, 'Reconciliation Other Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('planted mismatches', () => {
    let runId: string;
    const planted: Record<string, string> = {};
    let ghostTxRef: string;
    /**
     * A fixed hour in the past that no other test uses. Everything planted is moved into it (or
     * onto its edges), so the run sees exactly what was planted whatever the clocks do. Windows
     * taken from "now" failed twice: once catching another file's payment, and once missing one
     * of ours when the clock of Docker's VM, which Postgres runs in, stepped back.
     */
    const window = {
      from: new Date('2025-06-15T09:00:00.000Z'),
      to: new Date('2025-06-15T10:00:00.000Z'),
    };
    const inside = new Date('2025-06-15T09:30:00.000Z');

    /** Moves a payment, and its charge at the provider, to the given time. */
    const placeAt = async (paymentId: string, at: Date) => {
      await prisma.payment.update({ where: { id: paymentId }, data: { createdAt: at } });
      await prisma.sandboxCharge.updateMany({
        where: { txRef: paymentId },
        data: { createdAt: at },
      });
    };

    beforeAll(async () => {
      // Differences on the edges, which the run must not look at: just before the start, and
      // exactly at the end (the window includes its start and excludes its end).
      planted.justBefore = await pendingPayment();
      await setCharge(planted.justBefore, 'failed');
      planted.atTheEnd = await pendingPayment();
      await setCharge(planted.atTheEnd, 'failed');

      // Agreements: nothing to report.
      planted.bothPending = await pendingPayment();
      planted.bothSucceeded = await pendingPayment();
      await setCharge(planted.bothSucceeded, 'succeeded');
      await transition(planted.bothSucceeded, 'succeeded');

      // The one case fixed automatically: the customer paid, the webhook never came.
      planted.pendingButPaid = await pendingPayment();
      await setCharge(planted.pendingButPaid, 'succeeded');

      // Everything else: flagged for a person, and left exactly as it is.
      planted.succeededNotPaid = await pendingPayment();
      await transition(planted.succeededNotPaid, 'succeeded');
      planted.paidAfterExpiry = await pendingPayment();
      await transition(planted.paidAfterExpiry, 'expired');
      await setCharge(planted.paidAfterExpiry, 'succeeded');
      planted.pendingFailedThere = await pendingPayment();
      await setCharge(planted.pendingFailedThere, 'failed');
      planted.amountMismatch = await pendingPayment();
      await prisma.sandboxCharge.update({
        where: { txRef: planted.amountMismatch },
        data: { status: 'succeeded', amountMinor: 45_049n },
      });
      planted.missingAtProvider = await pendingPayment();
      await prisma.sandboxCharge.delete({ where: { txRef: planted.missingAtProvider } });

      // A charge at the provider naming a payment we never made.
      ghostTxRef = randomUUID();
      await prisma.sandboxCharge.create({
        data: { txRef: ghostTxRef, amountMinor: 999n, status: 'succeeded', behavior: 'succeed' },
      });

      // Another merchant's difference, for the scoping checks below.
      planted.otherMerchants = await pendingPayment(other);
      await transition(planted.otherMerchants, 'succeeded');

      for (const [name, id] of Object.entries(planted)) {
        const at =
          name === 'justBefore'
            ? new Date(window.from.getTime() - 1)
            : name === 'atTheEnd'
              ? window.to
              : // One exactly at the start, which belongs to the window.
                name === 'bothPending'
                ? window.from
                : inside;
        await placeAt(id, at);
      }
      await prisma.sandboxCharge.update({
        where: { txRef: ghostTxRef },
        data: { createdAt: inside },
      });

      const run = await reconciliation.run('sandbox', window);
      expect(run.status).toBe('completed');
      runId = run.id;
    });

    it('looks only at payments inside its window: its start included, its end excluded', async () => {
      expect(await itemsOf(runId, planted.justBefore ?? '')).toEqual([]);
      expect(await itemsOf(runId, planted.atTheEnd ?? '')).toEqual([]);
    });

    it('reports nothing where we and the provider agree', async () => {
      expect(await itemsOf(runId, planted.bothPending ?? '')).toEqual([]);
      expect(await itemsOf(runId, planted.bothSucceeded ?? '')).toEqual([]);
    });

    it('fixes pending-here-paid-there through the normal transition, and records it', async () => {
      const id = planted.pendingButPaid ?? '';

      expect(await itemsOf(runId, id)).toEqual([
        {
          kind: 'pending_but_paid',
          resolution: 'auto_fixed',
          localStatus: 'pending',
          providerStatus: 'succeeded',
        },
      ]);
      const payment = await prisma.payment.findUniqueOrThrow({
        where: { id },
        select: { status: true, events: { select: { reason: true }, orderBy: { version: 'asc' } } },
      });
      expect(payment.status).toBe('succeeded');
      expect(payment.events.at(-1)?.reason).toBe(`reconciliation:${runId}`);
      // Through transition(), so the ledger and the merchant's event follow as for any success.
      expect(await prisma.ledgerEntry.count({ where: { paymentId: id } })).toBe(2);
      expect(
        await prisma.outboxEvent.count({ where: { paymentId: id, type: 'payment.succeeded' } }),
      ).toBe(1);
    });

    it.each<[string, string, string, string]>([
      ['succeededNotPaid', 'succeeded_locally_not_paid', 'succeeded', 'pending'],
      ['paidAfterExpiry', 'paid_but_closed_locally', 'expired', 'succeeded'],
      ['pendingFailedThere', 'pending_locally_failed_at_provider', 'pending', 'failed'],
      ['amountMismatch', 'record_mismatch', 'pending', 'mismatch'],
      ['missingAtProvider', 'missing_at_provider', 'pending', 'not_found'],
    ])('flags %s as %s and changes nothing', async (name, kind, localStatus, providerStatus) => {
      const id = planted[name] ?? '';

      expect(await itemsOf(runId, id)).toEqual([
        { kind, resolution: 'flagged', localStatus, providerStatus },
      ]);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { id } });
      expect(payment.status).toBe(localStatus);
      expect(payment.updatedAt.getTime()).toBeLessThan(
        (
          await prisma.reconciliationRun.findUniqueOrThrow({ where: { id: runId } })
        ).startedAt.getTime() + 1,
      );
    });

    it('flags a transaction at the provider that names no payment of ours', async () => {
      expect(
        await prisma.reconciliationItem.findMany({
          where: { runId, providerTxRef: ghostTxRef },
          select: { kind: true, resolution: true, merchantId: true, providerAmountMinor: true },
        }),
      ).toEqual([
        {
          kind: 'unknown_to_us',
          resolution: 'flagged',
          merchantId: null,
          providerAmountMinor: 999n,
        },
      ]);
    });

    it('records what it checked', async () => {
      const run = await prisma.reconciliationRun.findUniqueOrThrow({ where: { id: runId } });
      expect(run).toMatchObject({
        status: 'completed',
        unverified: 0,
        unmatchable: 0,
        error: null,
      });
      // Nine payments planted in the window, one of them exactly at its start. At the provider:
      // eight of their charges (one was deleted) plus the ghost. The two on the edges count in
      // neither.
      expect(run.paymentsChecked).toBe(9);
      expect(run.providerTransactions).toBe(9);
    });

    it('a second run finds the fixed payment in agreement and flags the rest again', async () => {
      const second = await reconciliation.run('sandbox', window);

      expect(await itemsOf(second.id, planted.pendingButPaid ?? '')).toEqual([]);
      expect(await itemsOf(second.id, planted.succeededNotPaid ?? '')).toHaveLength(1);
    });

    describe('GET /v1/reconciliation/runs', () => {
      it("lists runs with this merchant's own counts", async () => {
        const body = await runsPage('/v1/reconciliation/runs?limit=100');

        expect(body.data.find((run) => run.id === runId)).toMatchObject({
          object: 'reconciliation_run',
          provider: 'sandbox',
          status: 'completed',
          auto_fixed: 1,
          flagged: 5,
        });
      });

      it('shows each merchant only its own items, and no provider-only ones', async () => {
        const mine = await itemsPage(`/v1/reconciliation/runs/${runId}/items?limit=100`);
        const theirs = await itemsPage(`/v1/reconciliation/runs/${runId}/items?limit=100`, other);

        const myPayments = new Set(mine.data.map((item) => item.payment_id));
        expect(myPayments.has(planted.succeededNotPaid ?? '')).toBe(true);
        expect(myPayments.has(planted.otherMerchants ?? '')).toBe(false);
        expect(mine.data.every((item) => item.payment_id !== null)).toBe(true);
        expect(theirs.data.map((item) => item.payment_id)).toEqual([planted.otherMerchants]);
      });

      it('answers 404 for an unknown run and 400 for a bad cursor', async () => {
        expect((await get(`/v1/reconciliation/runs/${randomUUID()}/items`)).error.code).toBe(
          'reconciliation_run_not_found',
        );
        expect((await get('/v1/reconciliation/runs/not-a-uuid/items')).status).toBe(404);
        expect((await get('/v1/reconciliation/runs?cursor=garbage')).error.code).toBe(
          'invalid_cursor',
        );
        expect((await get('/v1/reconciliation/runs?limit=0')).status).toBe(400);
      });
    });
  });

  describe('when the provider cannot answer', () => {
    it('counts a payment it could not verify instead of flagging or fixing it', async () => {
      const since = new Date(Date.now() - 1_000);
      const id = await pendingPayment();
      await setCharge(id, 'succeeded');
      vi.spyOn(sandbox, 'verifyPayment').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'outage'),
      );

      const run = await reconcileSince(since);

      expect(run.unverified).toBeGreaterThanOrEqual(1);
      expect(await itemsOf(run.id, id)).toEqual([]);
      expect((await prisma.payment.findUniqueOrThrow({ where: { id } })).status).toBe('pending');
    });

    it('fails the run, rather than claim nothing is unknown, when the provider list is unavailable', async () => {
      vi.spyOn(sandbox, 'listTransactions').mockRejectedValue(
        new ProviderUnavailableError('sandbox', 'outage'),
      );

      const run = await reconcileSince(new Date(Date.now() - 1_000));

      expect(run).toMatchObject({ status: 'failed' });
      expect(run.error).toContain('outage');
    });
  });

  describe('concurrency', () => {
    it.each(rounds)(
      'round %i: the auto-fix racing a late webhook applies the success once',
      async () => {
        const since = new Date(Date.now() - 1_000);
        const id = await pendingPayment();
        await setCharge(id, 'succeeded');
        const { body, signature } = signSandboxWebhook(
          {
            id: `sbx_evt_${randomUUID()}`,
            type: 'charge.succeeded',
            created_at: new Date().toISOString(),
            data: { tx_ref: id, status: 'succeeded' },
          },
          app.get<Env>(ENV).BIRRRAIL_SANDBOX_WEBHOOK_SECRET,
        );
        await request(baseUrl)
          .post('/v1/webhooks/sandbox')
          .set('Content-Type', 'application/json')
          .set(SANDBOX_SIGNATURE_HEADER, signature)
          .send(body)
          .expect(200);

        await Promise.all([reconcileSince(since), app.get(WebhookWorker).runOnce()]);

        expect(
          await prisma.paymentEvent.count({ where: { paymentId: id, toStatus: 'succeeded' } }),
        ).toBe(1);
        expect(await prisma.ledgerEntry.count({ where: { paymentId: id } })).toBe(2);
      },
    );
  });

  describe('pagination', () => {
    it('pages through runs that share one timestamp, each exactly once, newest first', async () => {
      const empty = {
        from: new Date('2000-01-01T00:00:00Z'),
        to: new Date('2000-01-01T00:00:01Z'),
      };
      const created = [];
      for (let index = 0; index < 25; index += 1) {
        created.push(await reconciliation.run('sandbox', empty));
      }
      // The worst case for keyset paging: identical timestamps, so only the id breaks ties.
      const tie = new Date('2099-01-01T00:00:00.000Z');
      await prisma.reconciliationRun.updateMany({
        where: { id: { in: created.map((run) => run.id) } },
        data: { startedAt: tie },
      });

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '?limit=10' : `?limit=10&cursor=${cursor}`;
        const body = await runsPage(`/v1/reconciliation/runs${query}`);
        seen.push(...body.data.map((run) => run.id));
        cursor = body.next_cursor;
        // The tied runs are the newest of all, so they fill the first three pages.
      } while (cursor !== null && seen.length < 25);

      const expected = created
        .map((run) => run.id)
        .sort()
        .reverse();
      expect(seen.slice(0, 25)).toEqual(expected);
    });
  });

  it('the scheduled job reconciles every enabled provider', async () => {
    expect(await app.get(ReconcileJob).run()).toBe('sandbox: completed');
  });
});
