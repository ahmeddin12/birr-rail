import type { PaymentStatus } from '@birr-rail/shared';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { MetricsSnapshot } from './metrics.js';

/**
 * Counts straight from the tables, at each scrape. The API and every worker give the same
 * answer, nothing is lost on restart, and the totals only grow: payments and delivery attempts
 * are never deleted.
 */
@Injectable()
export class MetricsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot(): Promise<MetricsSnapshot> {
    const [[totals], byStatus] = await Promise.all([
      this.prisma.$queryRaw<
        {
          payments_created: bigint;
          webhook_lag_seconds: number;
          webhook_events_dead: bigint;
          outbox_pending: bigint;
          outbox_dead: bigint;
          delivery_failures: bigint;
        }[]
      >`
        SELECT
          (SELECT count(*) FROM payments) AS payments_created,
          (SELECT COALESCE(EXTRACT(EPOCH FROM now() - min(received_at)), 0)::float8
             FROM provider_webhook_events WHERE status = 'received') AS webhook_lag_seconds,
          (SELECT count(*) FROM provider_webhook_events WHERE status = 'dead') AS webhook_events_dead,
          (SELECT count(*) FROM outbox_events WHERE status = 'pending') AS outbox_pending,
          (SELECT count(*) FROM outbox_events WHERE status = 'dead') AS outbox_dead,
          (SELECT count(*) FROM webhook_deliveries
             WHERE status_code IS NULL OR status_code NOT BETWEEN 200 AND 299) AS delivery_failures`,
      this.prisma.$queryRaw<{ status: PaymentStatus; count: bigint }[]>`
        SELECT status, count(*) FROM payments GROUP BY status`,
    ]);
    if (totals === undefined) throw new Error('The metrics query returned no row');

    return {
      paymentsCreated: Number(totals.payments_created),
      paymentsByStatus: Object.fromEntries(byStatus.map((row) => [row.status, Number(row.count)])),
      webhookLagSeconds: Math.round(totals.webhook_lag_seconds * 1000) / 1000,
      webhookEventsDead: Number(totals.webhook_events_dead),
      outboxPending: Number(totals.outbox_pending),
      outboxDead: Number(totals.outbox_dead),
      deliveryFailures: Number(totals.delivery_failures),
    };
  }
}
