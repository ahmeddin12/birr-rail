import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { ReconcileJob } from './reconcile.job.js';
import { ReconciliationController } from './reconciliation.controller.js';
import { ReconciliationService } from './reconciliation.service.js';

@Module({
  imports: [PaymentsModule, ProvidersModule],
  controllers: [ReconciliationController],
  providers: [ReconciliationService, ReconcileJob],
  exports: [ReconciliationService, ReconcileJob],
})
export class ReconciliationModule {}
