import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { ReconcileJob } from '../reconciliation/reconcile.job.js';
import { ReconciliationModule } from '../reconciliation/reconciliation.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { CleanupJob } from './cleanup.job.js';
import { ExpirePaymentsJob } from './expire-payments.job.js';
import { JobScheduler, SCHEDULED_JOBS } from './job-scheduler.js';
import { ResolveStuckPaymentsJob } from './resolve-stuck-payments.job.js';
import { SettlePendingRefundsJob } from './settle-pending-refunds.job.js';

/** Scheduled jobs. Registered in every process; only the worker process starts the scheduler. */
@Module({
  imports: [PaymentsModule, ProvidersModule, RefundsModule, ReconciliationModule],
  providers: [
    ExpirePaymentsJob,
    ResolveStuckPaymentsJob,
    SettlePendingRefundsJob,
    CleanupJob,
    {
      provide: SCHEDULED_JOBS,
      inject: [
        ExpirePaymentsJob,
        ResolveStuckPaymentsJob,
        SettlePendingRefundsJob,
        ReconcileJob,
        CleanupJob,
      ],
      useFactory: (...jobs: unknown[]) => jobs,
    },
    JobScheduler,
  ],
  exports: [JobScheduler],
})
export class JobsModule {}
