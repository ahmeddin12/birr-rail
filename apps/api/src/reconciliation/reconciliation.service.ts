import {
  type ProviderTransaction,
  ProviderUnavailableError,
  type TransactionWindow,
} from '@birr-rail/provider-kit';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ReconciliationRun } from '../generated/prisma/client.js';
import { PaymentVerifier } from '../payments/payment-verifier.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { describeError } from '../webhooks/webhook-queue.service.js';
import { type Classification, type ProviderSide, classify } from './classify.js';

const isPaymentId = (value: string) => z.uuid().safeParse(value).success;

/**
 * Compares our payments with one provider's records over a window of time:
 * 1. every payment of ours in the window is checked with verifyPayment() (the same checked path
 *    as webhooks and jobs) and classified. Pending here and paid there is applied through
 *    transition(); every other difference is recorded for a person;
 * 2. the provider's own list is scanned for transactions naming a payment we do not have.
 * Calls the provider with no transaction open; the one fix goes through transition() like any
 * other status change, so a webhook arriving at the same moment cannot apply it twice.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviders,
    private readonly verifier: PaymentVerifier,
    private readonly payments: PaymentsService,
  ) {}

  async run(provider: string, window: TransactionWindow): Promise<ReconciliationRun> {
    const run = await this.prisma.reconciliationRun.create({
      data: { provider, windowStart: window.from, windowEnd: window.to },
    });
    const counts = { paymentsChecked: 0, unverified: 0, providerTransactions: 0, unmatchable: 0 };
    try {
      await this.checkOurPayments(run, window, counts);
      await this.checkProviderList(run, window, counts);
      return await this.prisma.reconciliationRun.update({
        where: { id: run.id },
        data: { ...counts, status: 'completed', finishedAt: new Date() },
      });
    } catch (error) {
      this.logger.error(
        { reconciliationRunId: run.id, provider, error: describeError(error) },
        'Reconciliation run failed',
      );
      return this.prisma.reconciliationRun.update({
        where: { id: run.id },
        data: { ...counts, status: 'failed', finishedAt: new Date(), error: describeError(error) },
      });
    }
  }

  private async checkOurPayments(
    run: ReconciliationRun,
    window: TransactionWindow,
    counts: { paymentsChecked: number; unverified: number },
  ): Promise<void> {
    const payments = await this.prisma.payment.findMany({
      where: { provider: run.provider, createdAt: { gte: window.from, lt: window.to } },
      select: { id: true, merchantId: true, provider: true, status: true, amountMinor: true },
      orderBy: { createdAt: 'asc' },
    });

    for (const payment of payments) {
      let side: ProviderSide;
      try {
        const verdict = await this.verifier.check(payment, { reconciliationRunId: run.id });
        side = verdict.kind === 'status' ? verdict.status : verdict.kind;
      } catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        counts.unverified += 1;
        continue;
      }
      counts.paymentsChecked += 1;

      let decision: Classification | null = classify(payment.status, side);
      if (decision?.resolution === 'auto_fixed') {
        const result = await this.payments.transition(
          payment.id,
          'succeeded',
          `reconciliation:${run.id}`,
        );
        if (result.outcome === 'unchanged') {
          decision = null; // A webhook got there first: the two agree now.
        } else if (result.outcome !== 'applied') {
          decision = { kind: 'auto_fix_failed', resolution: 'flagged' };
        }
      }
      if (decision === null) continue;

      await this.prisma.reconciliationItem.create({
        data: {
          runId: run.id,
          paymentId: payment.id,
          merchantId: payment.merchantId,
          kind: decision.kind,
          resolution: decision.resolution,
          localStatus: payment.status,
          providerStatus: side,
          localAmountMinor: payment.amountMinor,
        },
      });
    }
  }

  private async checkProviderList(
    run: ReconciliationRun,
    window: TransactionWindow,
    counts: { providerTransactions: number; unmatchable: number },
  ): Promise<void> {
    // A missing or failing list fails the run: "nothing unknown at the provider" must not be
    // reported when the provider was never asked.
    const transactions = await this.providers.get(run.provider).listTransactions(window);
    counts.providerTransactions = transactions.length;

    const withRef = transactions.filter(
      (transaction): transaction is ProviderTransaction & { txRef: string } =>
        transaction.txRef !== null,
    );
    counts.unmatchable = transactions.length - withRef.length;
    // Matched against all our payments with this provider, not only the window's: the
    // provider's clock and ours may put the same payment on different sides of an edge.
    const known = new Set(
      (
        await this.prisma.payment.findMany({
          where: {
            provider: run.provider,
            id: { in: withRef.map((t) => t.txRef).filter(isPaymentId) },
          },
          select: { id: true },
        })
      ).map((payment) => payment.id),
    );

    for (const transaction of withRef) {
      if (known.has(transaction.txRef)) continue;
      await this.prisma.reconciliationItem.create({
        data: {
          runId: run.id,
          kind: 'unknown_to_us',
          resolution: 'flagged',
          providerStatus: transaction.status,
          providerAmountMinor: BigInt(transaction.amountMinor),
          providerTxRef: transaction.txRef,
        },
      });
    }
  }
}
