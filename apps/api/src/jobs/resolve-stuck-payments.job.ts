import { ProviderUnavailableError } from '@birr-rail/provider-kit';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PaymentVerifier } from '../payments/payment-verifier.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ScheduledJob } from './job-scheduler.js';

const BATCH = 100;

/**
 * Resolves payments left as created because the provider's answer to the create call was
 * unknown (Phase 2's 502). Only old enough ones: the request that created them must be over.
 * - unknown to the provider: it never got the request, so failed;
 * - pending there: pending (it will expire normally if nobody pays);
 * - succeeded there: pending, then succeeded, in one transaction;
 * - failed there: failed;
 * - no usable answer: left for the next run.
 */
@Injectable()
export class ResolveStuckPaymentsJob implements ScheduledJob {
  readonly name = 'resolve-stuck-payments';
  readonly everySeconds = 60;
  readonly leaseSeconds = 300;

  constructor(
    private readonly prisma: PrismaService,
    private readonly verifier: PaymentVerifier,
    private readonly payments: PaymentsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async run(): Promise<string> {
    const stuck = await this.prisma.$queryRaw<
      { id: string; provider: string; amountMinor: bigint }[]
    >`
      SELECT id, provider, amount_minor AS "amountMinor" FROM payments
      WHERE status = 'created'
        AND created_at <= now() - ${this.env.BIRRRAIL_STUCK_AFTER_SECONDS}::int * interval '1 second'
      ORDER BY created_at LIMIT ${BATCH}`;

    const counts = { failed: 0, pending: 0, succeeded: 0, skipped: 0 };
    for (const payment of stuck) {
      let verdict;
      try {
        verdict = await this.verifier.check(payment, { job: this.name });
      } catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        counts.skipped += 1;
        continue;
      }
      if (verdict.kind === 'mismatch' || verdict.kind === 'live') {
        counts.skipped += 1;
        continue;
      }
      if (verdict.kind === 'not_found' || verdict.status === 'failed') {
        const reason =
          verdict.kind === 'not_found' ? 'stuck:not_at_provider' : 'stuck:failed_at_provider';
        await this.payments.transition(payment.id, 'failed', reason);
        counts.failed += 1;
      } else if (verdict.status === 'pending') {
        await this.payments.transition(payment.id, 'pending', 'stuck:pending_at_provider');
        counts.pending += 1;
      } else {
        // Both moves are allowed ones, applied together so nobody sees it half done.
        await this.prisma.$transaction(async (tx) => {
          await this.payments.transitionWithin(tx, payment.id, 'pending', 'stuck:paid_at_provider');
          await this.payments.transitionWithin(
            tx,
            payment.id,
            'succeeded',
            'stuck:paid_at_provider',
          );
        });
        counts.succeeded += 1;
      }
    }
    return JSON.stringify({ stuck: stuck.length, ...counts });
  }
}
