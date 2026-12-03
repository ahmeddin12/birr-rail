import { ProviderUnavailableError } from '@birr-rail/provider-kit';
import { Injectable } from '@nestjs/common';
import { PaymentVerifier } from '../payments/payment-verifier.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ScheduledJob } from './job-scheduler.js';

const BATCH = 100;

/**
 * Ends pending payments whose checkout time has run out, but only after asking the provider:
 * a customer may have paid just before the deadline and the webhook may be late or lost.
 * - paid at the provider: applied as succeeded (pending here, succeeded there: the one case
 *   Birr Rail fixes by itself);
 * - failed there: failed;
 * - still pending there, or unknown to it: expired;
 * - no usable answer: left pending for the next run. Never expired on a guess.
 */
@Injectable()
export class ExpirePaymentsJob implements ScheduledJob {
  readonly name = 'expire-payments';
  readonly everySeconds = 60;
  readonly leaseSeconds = 300;

  constructor(
    private readonly prisma: PrismaService,
    private readonly verifier: PaymentVerifier,
    private readonly payments: PaymentsService,
  ) {}

  async run(): Promise<string> {
    // The database's clock decides what is overdue, the same clock that wrote expires_at.
    const due = await this.prisma.$queryRaw<
      { id: string; provider: string; amountMinor: bigint }[]
    >`
      SELECT id, provider, amount_minor AS "amountMinor" FROM payments
      WHERE status = 'pending' AND expires_at <= now()
      ORDER BY expires_at LIMIT ${BATCH}`;

    const counts = { expired: 0, succeeded: 0, failed: 0, skipped: 0 };
    for (const payment of due) {
      let verdict;
      try {
        verdict = await this.verifier.check(payment, { job: this.name });
      } catch (error) {
        if (!(error instanceof ProviderUnavailableError)) throw error;
        counts.skipped += 1;
        continue;
      }
      if (verdict.kind === 'mismatch' || verdict.kind === 'live') {
        counts.skipped += 1; // Logged by the verifier; reconciliation flags it.
        continue;
      }
      if (verdict.kind === 'status' && verdict.status === 'succeeded') {
        await this.payments.transition(payment.id, 'succeeded', 'expiry_check:paid_at_provider');
        counts.succeeded += 1;
      } else if (verdict.kind === 'status' && verdict.status === 'failed') {
        await this.payments.transition(payment.id, 'failed', 'expiry_check:failed_at_provider');
        counts.failed += 1;
      } else {
        await this.payments.transition(payment.id, 'expired', 'expired');
        counts.expired += 1;
      }
    }
    return JSON.stringify({ due: due.length, ...counts });
  }
}
