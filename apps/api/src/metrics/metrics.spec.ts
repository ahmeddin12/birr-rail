import { describe, expect, it } from 'vitest';
import { renderMetrics } from './metrics.js';

describe('renderMetrics', () => {
  it('writes the Prometheus text format, with every payment status present', () => {
    const text = renderMetrics({
      paymentsCreated: 12,
      paymentsByStatus: { pending: 3, succeeded: 8, failed: 1 },
      webhookLagSeconds: 2.5,
      webhookEventsDead: 0,
      outboxPending: 4,
      outboxDead: 1,
      deliveryFailures: 7,
    });

    expect(text).toBe(
      [
        '# HELP birrrail_payments_created_total Payments created.',
        '# TYPE birrrail_payments_created_total counter',
        'birrrail_payments_created_total 12',
        '# HELP birrrail_payments_by_status Payments in each status now.',
        '# TYPE birrrail_payments_by_status gauge',
        'birrrail_payments_by_status{status="created"} 0',
        'birrrail_payments_by_status{status="pending"} 3',
        'birrrail_payments_by_status{status="succeeded"} 8',
        'birrrail_payments_by_status{status="failed"} 1',
        'birrrail_payments_by_status{status="expired"} 0',
        'birrrail_payments_by_status{status="refunded"} 0',
        '# HELP birrrail_webhook_processing_lag_seconds How long the oldest provider webhook not yet processed has waited; 0 when none waits.',
        '# TYPE birrrail_webhook_processing_lag_seconds gauge',
        'birrrail_webhook_processing_lag_seconds 2.5',
        '# HELP birrrail_webhook_events_dead Provider webhooks given up on after their last attempt.',
        '# TYPE birrrail_webhook_events_dead gauge',
        'birrrail_webhook_events_dead 0',
        '# HELP birrrail_outbox_pending Merchant webhook events waiting to be delivered.',
        '# TYPE birrrail_outbox_pending gauge',
        'birrrail_outbox_pending 4',
        '# HELP birrrail_outbox_dead Merchant webhook events given up on after their last attempt.',
        '# TYPE birrrail_outbox_dead gauge',
        'birrrail_outbox_dead 1',
        '# HELP birrrail_delivery_failures_total Attempts to deliver a webhook to a merchant that failed.',
        '# TYPE birrrail_delivery_failures_total counter',
        'birrrail_delivery_failures_total 7',
        '',
      ].join('\n'),
    );
  });
});
