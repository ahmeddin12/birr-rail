import { Module } from '@nestjs/common';
import { RESOLVER, systemResolver } from './destination-guard.js';
import { WebhookEndpointsController } from './webhook-endpoints.controller.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

/** Outbound webhooks: merchants' endpoints, the outbox dispatcher and manual retries. */
@Module({
  controllers: [WebhookEndpointsController],
  providers: [WebhookEndpointsService, { provide: RESOLVER, useValue: systemResolver }],
})
export class OutboxModule {}
