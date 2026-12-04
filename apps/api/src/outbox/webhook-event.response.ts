import type { OutboxEvent, Prisma, WebhookDelivery } from '../generated/prisma/client.js';
import type { OutboxStatus } from '../generated/prisma/enums.js';

/** Attempts shown with each event, newest first. Enough to see why delivery keeps failing. */
export const DELIVERIES_SHOWN = 10;

export interface DeliveryAttemptResponse {
  attempt: number;
  url: string;
  /** Null when no HTTP response arrived (blocked address, timeout, connection error). */
  status_code: number | null;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

/** A webhook event for the merchant and how its delivery is going. Not its payload. */
export interface WebhookEventResponse {
  /** The id the merchant's endpoint receives, stable across retries. */
  id: string;
  object: 'event';
  type: string;
  payment_id: string | null;
  status: OutboxStatus;
  /** Attempts since the event was queued, or last retried. */
  attempts: number;
  last_error: string | null;
  /** When the next attempt is due, while the event is pending. */
  next_attempt_at: string | null;
  created_at: string;
  finished_at: string | null;
  deliveries: DeliveryAttemptResponse[];
}

/** Include this when loading events for toWebhookEventResponse(). */
export const deliveriesIncluded = {
  deliveries: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: DELIVERIES_SHOWN },
} satisfies Prisma.OutboxEventInclude;

export function toWebhookEventResponse(
  event: OutboxEvent & { deliveries: WebhookDelivery[] },
): WebhookEventResponse {
  return {
    id: `evt_${event.id}`,
    object: 'event',
    type: event.type,
    payment_id: event.paymentId,
    status: event.status,
    attempts: event.attempts,
    last_error: event.lastError,
    next_attempt_at: event.status === 'pending' ? event.availableAt.toISOString() : null,
    created_at: event.createdAt.toISOString(),
    finished_at: event.finishedAt?.toISOString() ?? null,
    deliveries: event.deliveries.map((delivery) => ({
      attempt: delivery.attempt,
      url: delivery.url,
      status_code: delivery.statusCode,
      error: delivery.error,
      duration_ms: delivery.durationMs,
      created_at: delivery.createdAt.toISOString(),
    })),
  };
}
