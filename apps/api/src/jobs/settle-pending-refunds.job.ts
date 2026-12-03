import { ProviderUnavailableError, type VerifyRefundResult } from '@birr-rail/provider-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { RefundsService } from '../refunds/refunds.service.js';
import type { ScheduledJob } from './job-scheduler.js';

const BATCH = 100;

/**
 * Settles refunds still pending: ones the provider is processing, and ones whose request had
 * no clear answer. Asks the provider by our refund id:
 * - succeeded there, for the same amount: succeeded;
 * - failed there: failed;
 * - unknown to it, once old enough that the request is surely over: failed (it never got it);
 * - still pending, or no usable answer: left for the next run.
 */
@Injectable()
export class SettlePendingRefundsJob implements ScheduledJob {
  readonly name = 'settle-pending-refunds';
  readonly everySeconds = 60;
  readonly leaseSeconds = 300;
  private readonly logger = new Logger(SettlePendingRefundsJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviders,
    private readonly refunds: RefundsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async run(): Promise<string> {
    const pending = await this.prisma.$queryRaw<
      { id: string; provider: string; amountMinor: bigint; old: boolean }[]
    >`
      SELECT r.id, p.provider, r.amount_minor AS "amountMinor",
             r.created_at <= now() - ${this.env.BIRRRAIL_STUCK_AFTER_SECONDS}::int * interval '1 second' AS old
      FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE r.status = 'pending'
      ORDER BY r.created_at LIMIT ${BATCH}`;

    const counts = { succeeded: 0, failed: 0, waiting: 0, skipped: 0 };
    for (const refund of pending) {
      const provider = this.providers.find(refund.provider);
      if (provider === undefined) {
        counts.skipped += 1;
        continue;
      }
      let verified: VerifyRefundResult;
      try {
        verified = await provider.verifyRefund(refund.id);
      } catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        counts.skipped += 1;
        continue;
      }

      if (verified.kind === 'not_found') {
        if (refund.old) {
          await this.refunds.settle(refund.id, 'failed', 'not_at_provider');
          counts.failed += 1;
        } else {
          counts.waiting += 1;
        }
      } else if (verified.status === 'pending') {
        counts.waiting += 1;
      } else if (verified.status === 'failed') {
        await this.refunds.settle(refund.id, 'failed', 'failed_at_provider');
        counts.failed += 1;
      } else if (BigInt(verified.amountMinor) !== refund.amountMinor) {
        this.logger.error(
          {
            refundId: refund.id,
            expected: Number(refund.amountMinor),
            reported: verified.amountMinor,
          },
          'Provider refunded a different amount; not applied',
        );
        counts.skipped += 1;
      } else {
        await this.refunds.settle(refund.id, 'succeeded');
        counts.succeeded += 1;
      }
    }
    return JSON.stringify({ pending: pending.length, ...counts });
  }
}
