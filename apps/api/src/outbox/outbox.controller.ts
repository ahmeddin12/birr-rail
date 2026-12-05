import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError } from '../errors/api-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import { OutboxStatus } from '../generated/prisma/enums.js';
import {
  type Page,
  afterCursor,
  decodeCursor,
  pageQuerySchema,
  toPage,
} from '../pagination/cursor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ValidQuery } from '../validation/valid-params.js';
import { OutboxQueueService } from './outbox-queue.service.js';
import {
  type WebhookEventResponse,
  deliveriesIncluded,
  toWebhookEventResponse,
} from './webhook-event.response.js';

const EVENT_ID = /^evt_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const listEventsQuerySchema = pageQuerySchema.extend({
  /**
   * One of the statuses, or "failing": everything that needs a person or is struggling. That is
   * dead, no_endpoint, and pending events that have failed at least once.
   */
  status: z.enum([...Object.values(OutboxStatus), 'failing']).optional(),
});

type ListEventsQuery = z.output<typeof listEventsQuerySchema>;

const FAILING: Prisma.OutboxEventWhereInput = {
  OR: [{ status: { in: ['dead', 'no_endpoint'] } }, { status: 'pending', attempts: { gt: 0 } }],
};

const notFound = () => new ApiError(404, 'not_found_error', 'event_not_found', 'No such event.');

export interface RetryResponse {
  id: string;
  object: 'event';
  status: 'pending';
}

@ApiTags('Webhook events')
@Controller('v1/outbox')
export class OutboxController {
  constructor(
    private readonly queue: OutboxQueueService,
    private readonly prisma: PrismaService,
  ) {}

  /** The merchant's webhook events, newest first, optionally only one status or the failing. */
  @Get('events')
  async list(
    @CurrentMerchant() merchantId: string,
    @ValidQuery(listEventsQuerySchema) query: ListEventsQuery,
  ): Promise<Page<WebhookEventResponse>> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const status: Prisma.OutboxEventWhereInput =
      query.status === undefined
        ? {}
        : query.status === 'failing'
          ? FAILING
          : { status: query.status };
    const events = await this.prisma.outboxEvent.findMany({
      // AND, not spread: the status filter and the cursor each need an OR of their own.
      where: { merchantId, AND: [status, afterCursor(cursor, 'createdAt')] },
      include: deliveriesIncluded,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    return toPage(
      events,
      query.limit,
      (event) => ({ at: event.createdAt, id: event.id }),
      toWebhookEventResponse,
    );
  }

  @Get('events/:id')
  async get(
    @CurrentMerchant() merchantId: string,
    @Param('id') publicId: string,
  ): Promise<WebhookEventResponse> {
    const uuid = EVENT_ID.exec(publicId)?.[1];
    const event =
      uuid === undefined
        ? null
        : await this.prisma.outboxEvent.findFirst({
            where: { id: uuid, merchantId },
            include: deliveriesIncluded,
          });
    if (event === null) {
      throw notFound();
    }
    return toWebhookEventResponse(event);
  }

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
      throw notFound();
    }
    throw new ApiError(
      409,
      'invalid_request_error',
      'event_not_retryable',
      `Only dead or undelivered events can be retried; this one is ${existing.status}.`,
    );
  }
}
