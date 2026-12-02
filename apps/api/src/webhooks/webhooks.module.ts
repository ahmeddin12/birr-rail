import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module.js';
import { WebhookEventsService } from './webhook-events.service.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  imports: [ProvidersModule],
  controllers: [WebhooksController],
  providers: [WebhookEventsService],
})
export class WebhooksModule {}
