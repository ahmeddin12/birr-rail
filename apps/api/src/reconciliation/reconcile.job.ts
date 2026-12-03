import { Injectable } from '@nestjs/common';
import type { ScheduledJob } from '../jobs/job-scheduler.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { ReconciliationService } from './reconciliation.service.js';

const HOUR_MS = 3_600_000;

/**
 * Reconciles every enabled provider once an hour over the last 25 hours, ending 5 minutes ago.
 * Windows overlap so nothing falls between two runs; the last 5 minutes are left out because
 * payments that new may still be in flight, and would only show up as noise.
 */
@Injectable()
export class ReconcileJob implements ScheduledJob {
  readonly name = 'reconcile';
  readonly everySeconds = 3_600;
  readonly leaseSeconds = 1_800;

  constructor(
    private readonly providers: PaymentProviders,
    private readonly reconciliation: ReconciliationService,
  ) {}

  async run(): Promise<string> {
    const to = new Date(Date.now() - 5 * 60_000);
    const from = new Date(to.getTime() - 25 * HOUR_MS);
    const summaries: string[] = [];
    for (const provider of this.providers.names()) {
      const run = await this.reconciliation.run(provider, { from, to });
      summaries.push(`${provider}: ${run.status}`);
    }
    return summaries.join(', ');
  }
}
