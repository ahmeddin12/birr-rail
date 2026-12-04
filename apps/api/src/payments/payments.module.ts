import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { PaymentActivityController } from './payment-activity.controller.js';
import { PaymentVerifier } from './payment-verifier.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [IdempotencyModule, ProvidersModule],
  controllers: [PaymentsController, PaymentActivityController],
  providers: [PaymentsService, PaymentVerifier],
  exports: [PaymentsService, PaymentVerifier],
})
export class PaymentsModule {}
