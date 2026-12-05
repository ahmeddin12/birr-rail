import type { PaymentStatusChange, ProviderWebhook, Refund, WebhookEvent } from './api-types';
import { describeAttempt, explainReason, explainWebhookOutcome, isRefusedOutcome } from './explain';
import { formatAmount } from './format';

export type Tone = 'neutral' | 'good' | 'bad' | 'warn';

export interface TimelineEntry {
  at: string;
  title: string;
  detail: string;
  tone: Tone;
}

const STATUS_TONE: Record<string, Tone> = {
  succeeded: 'good',
  failed: 'bad',
  expired: 'warn',
};

/**
 * Everything recorded about one payment, in the order it happened: its status changes, the
 * provider's webhooks, what the merchant was sent, and its refunds. Presentation only: every
 * fact comes from the API.
 */
export function buildTimeline(activity: {
  history: PaymentStatusChange[];
  providerWebhooks: ProviderWebhook[];
  webhookEvents: WebhookEvent[];
  refunds: Refund[];
}): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...activity.history.map((change) => ({
      at: change.created_at,
      title: `Status ${change.from_status} → ${change.to_status}`,
      detail: explainReason(change.reason),
      tone: STATUS_TONE[change.to_status] ?? 'neutral',
    })),
    ...activity.providerWebhooks.map((webhook) => ({
      at: webhook.received_at,
      title: `Webhook from ${webhook.provider}: ${webhook.event_type}`,
      detail:
        webhook.status === 'dead'
          ? `Could not be processed after ${webhook.attempts} attempts: ${webhook.last_error ?? 'unknown error'}.`
          : explainWebhookOutcome(webhook.outcome),
      tone:
        webhook.status === 'dead' || isRefusedOutcome(webhook.outcome)
          ? ('bad' as const)
          : ('neutral' as const),
    })),
    ...activity.webhookEvents.map((event) => ({
      at: event.created_at,
      title: `Sent to you: ${event.type}`,
      ...describeDelivery(event),
    })),
    ...activity.refunds.map((refund) => ({
      at: refund.created_at,
      title: `Refund of ${formatAmount(refund.amount_minor)}`,
      detail:
        refund.status === 'failed'
          ? `Failed${refund.failure_code === null ? '' : ` (${refund.failure_code})`}.`
          : refund.status === 'pending'
            ? 'Waiting for the provider.'
            : 'Succeeded.',
      tone: refund.status === 'failed' ? ('bad' as const) : ('neutral' as const),
    })),
  ];
  // Stable: entries with the same time keep the order above, status change first.
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** How delivery of one event to the merchant is going, in a sentence. */
export function describeDelivery(event: WebhookEvent): { detail: string; tone: Tone } {
  const last = event.deliveries[0];
  const lastResult = last === undefined ? '' : ` Last attempt: ${describeAttempt(last)}.`;
  switch (event.status) {
    case 'delivered':
      return { detail: 'Delivered to your endpoint.', tone: 'good' };
    case 'no_endpoint':
      return { detail: 'Not sent: no webhook endpoint was set. It can be retried.', tone: 'warn' };
    case 'dead':
      return {
        detail: `Not delivered: gave up after ${event.attempts} attempts.${lastResult} It can be retried.`,
        tone: 'bad',
      };
    case 'pending':
      return event.attempts === 0
        ? { detail: 'Queued for delivery.', tone: 'neutral' }
        : {
            detail: `Retrying: ${event.attempts} failed ${event.attempts === 1 ? 'attempt' : 'attempts'} so far.${lastResult}`,
            tone: 'warn',
          };
  }
}
