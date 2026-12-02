import type { ParsedWebhook } from '@birr-rail/provider-kit';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class WebhookEventsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores the event once per (provider, event id) and, by doing so, queues it for the worker.
   * skipDuplicates is INSERT ... ON CONFLICT DO NOTHING: the unique constraint picks one winner
   * among concurrent deliveries, with no check-then-insert gap. Returns stored: false for a
   * duplicate.
   */
  async record(
    provider: string,
    event: ParsedWebhook,
    rawBody: Buffer,
  ): Promise<{ stored: boolean }> {
    const { count } = await this.prisma.providerWebhookEvent.createMany({
      data: [
        {
          provider,
          providerEventId: event.eventId,
          eventType: event.eventType,
          txRef: event.txRef,
          rawBody: new Uint8Array(rawBody),
        },
      ],
      skipDuplicates: true,
    });
    return { stored: count === 1 };
  }
}
