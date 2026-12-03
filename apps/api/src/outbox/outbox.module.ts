import { Module } from '@nestjs/common';
import { RESOLVER, systemResolver } from './destination-guard.js';
import { OutboxController } from './outbox.controller.js';
import { OutboxDispatcher } from './outbox-dispatcher.js';
import { OutboxQueueService } from './outbox-queue.service.js';
import { WebhookEndpointsController } from './webhook-endpoints.controller.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

/** Outbound webhooks: merchants' endpoints, the outbox dispatcher and manual retries. */
@Module({
  controllers: [WebhookEndpointsController, OutboxController],
  providers: [
    WebhookEndpointsService,
    OutboxQueueService,
    OutboxDispatcher,
    { provide: RESOLVER, useValue: systemResolver },
  ],
  exports: [OutboxDispatcher],
})
export class OutboxModule {}
