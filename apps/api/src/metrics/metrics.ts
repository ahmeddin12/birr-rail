import { PAYMENT_STATUSES, type PaymentStatus } from '@birr-rail/shared';

/** What /metrics reports. Read from the database, so any process gives the same answer. */
export interface MetricsSnapshot {
  paymentsCreated: number;
  paymentsByStatus: Partial<Record<PaymentStatus, number>>;
  /** How long the oldest provider webhook still waiting has waited. 0 when none waits. */
  webhookLagSeconds: number;
  webhookEventsDead: number;
  outboxPending: number;
  outboxDead: number;
  deliveryFailures: number;
}

type Sample = [labels: string, value: number];

function metric(
  name: string,
  help: string,
  type: 'counter' | 'gauge',
  samples: Sample[],
): string[] {
  return [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} ${type}`,
    ...samples.map(([labels, value]) => `${name}${labels} ${String(value)}`),
  ];
}

/** The Prometheus text format (version 0.0.4). */
export function renderMetrics(snapshot: MetricsSnapshot): string {
  return [
    ...metric('birrrail_payments_created_total', 'Payments created.', 'counter', [
      ['', snapshot.paymentsCreated],
    ]),
    ...metric(
      'birrrail_payments_by_status',
      'Payments in each status now.',
      'gauge',
      // Every status, zero included: a series that vanishes looks like a scrape gap.
      PAYMENT_STATUSES.map((status) => [
        `{status="${status}"}`,
        snapshot.paymentsByStatus[status] ?? 0,
      ]),
    ),
    ...metric(
      'birrrail_webhook_processing_lag_seconds',
      'How long the oldest provider webhook not yet processed has waited; 0 when none waits.',
      'gauge',
      [['', snapshot.webhookLagSeconds]],
    ),
    ...metric(
      'birrrail_webhook_events_dead',
      'Provider webhooks given up on after their last attempt.',
      'gauge',
      [['', snapshot.webhookEventsDead]],
    ),
    ...metric(
      'birrrail_outbox_pending',
      'Merchant webhook events waiting to be delivered.',
      'gauge',
      [['', snapshot.outboxPending]],
    ),
    ...metric(
      'birrrail_outbox_dead',
      'Merchant webhook events given up on after their last attempt.',
      'gauge',
      [['', snapshot.outboxDead]],
    ),
    ...metric(
      'birrrail_delivery_failures_total',
      'Attempts to deliver a webhook to a merchant that failed.',
      'counter',
      [['', snapshot.deliveryFailures]],
    ),
    '',
  ].join('\n');
}
