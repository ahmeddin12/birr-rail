import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError } from '../errors/api-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { OutboxQueueService } from './outbox-queue.service.js';

const EVENT_ID = /^evt_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export interface RetryResponse {
  id: string;
  object: 'event';
  status: 'pending';
}

@Controller('v1/outbox')
export class OutboxController {
  constructor(
    private readonly queue: OutboxQueueService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Queues a dead (or never delivered) event again, with a fresh set of attempts. Only the
   * owning merchant can: another merchant's event is indistinguishable from a missing one.
   */
  @Post(':id/retry')
  @HttpCode(202)
  async retry(
    @CurrentMerchant() merchantId: string,
    @Param('id') publicId: string,
  ): Promise<RetryResponse> {
    const uuid = EVENT_ID.exec(publicId)?.[1];
    if (uuid !== undefined && (await this.queue.requeue(merchantId, uuid))) {
      return { id: publicId, object: 'event', status: 'pending' };
    }

    const existing =
      uuid === undefined
        ? null
        : await this.prisma.outboxEvent.findFirst({
            where: { id: uuid, merchantId },
            select: { status: true },
          });
    if (existing === null) {
      throw new ApiError(404, 'not_found_error', 'event_not_found', 'No such event.');
    }
    throw new ApiError(
      409,
      'invalid_request_error',
      'event_not_retryable',
      `Only dead or undelivered events can be retried; this one is ${existing.status}.`,
    );
  }
}
