import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { WebhookEventsService } from './webhook-events.service.js';
import { WebhookProcessor } from './webhook-processor.service.js';
import { WebhookQueueService } from './webhook-queue.service.js';
import { WebhookWorker } from './webhook-worker.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  imports: [PaymentsModule, ProvidersModule],
  controllers: [WebhooksController],
  providers: [WebhookEventsService, WebhookQueueService, WebhookProcessor, WebhookWorker],
  exports: [WebhookWorker],
})
export class WebhooksModule {}
