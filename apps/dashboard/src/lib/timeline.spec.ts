import { describe, expect, it } from 'vitest';
import type { PaymentStatusChange, ProviderWebhook, Refund, WebhookEvent } from './api-types';
import { buildTimeline, describeDelivery } from './timeline';

const change = (from: string, to: string, reason: string, at: string): PaymentStatusChange => ({
  object: 'payment_status_change',
  from_status: from as PaymentStatusChange['from_status'],
  to_status: to as PaymentStatusChange['to_status'],
  reason,
  version: 1,
  created_at: at,
});

const event = (fields: Partial<WebhookEvent>): WebhookEvent => ({
  id: 'evt_1',
  object: 'event',
  type: 'payment.failed',
  payment_id: 'p1',
  status: 'pending',
  attempts: 0,
  last_error: null,
  next_attempt_at: null,
  created_at: '2026-12-04T10:00:02.000Z',
  finished_at: null,
  deliveries: [],
  ...fields,
});

const webhook: ProviderWebhook = {
  id: 'w1',
  object: 'provider_webhook',
  provider: 'sandbox',
  event_type: 'charge.succeeded',
  status: 'processed',
  outcome: 'verification_mismatch',
  attempts: 1,
  last_error: null,
  received_at: '2026-12-04T10:00:01.000Z',
  processed_at: '2026-12-04T10:00:01.500Z',
};

const refund: Refund = {
  id: 'r1',
  object: 'refund',
  payment_id: 'p1',
  status: 'failed',
  amount_minor: 10_000,
  currency: 'ETB',
  reason: null,
  failure_code: 'sandbox_not_refundable',
  created_at: '2026-12-04T10:00:03.000Z',
  updated_at: '2026-12-04T10:00:03.000Z',
};

describe('buildTimeline', () => {
  it('tells the story in time order, from every source', () => {
    const timeline = buildTimeline({
      history: [
        change('created', 'pending', 'provider_checkout_created', '2026-12-04T10:00:00.000Z'),
        change('pending', 'failed', 'webhook:sandbox:e1', '2026-12-04T10:00:02.000Z'),
      ],
      providerWebhooks: [webhook],
      webhookEvents: [event({ status: 'dead', attempts: 12, deliveries: [] })],
      refunds: [refund],
    });

    expect(timeline.map((entry) => [entry.title, entry.tone])).toEqual([
      ['Status created → pending', 'neutral'],
      ['Webhook from sandbox: charge.succeeded', 'bad'],
      ['Status pending → failed', 'bad'],
      ['Sent to you: payment.failed', 'bad'],
      ['Refund of ETB 100.00', 'bad'],
    ]);
    expect(timeline[1]?.detail).toMatch(/^Refused/);
    expect(timeline[4]?.detail).toBe('Failed (sandbox_not_refundable).');
  });

  it('says why a provider webhook could not be processed at all', () => {
    const [entry] = buildTimeline({
      history: [],
      providerWebhooks: [{ ...webhook, status: 'dead', attempts: 10, last_error: 'timeout' }],
      webhookEvents: [],
      refunds: [],
    });
    expect(entry?.detail).toBe('Could not be processed after 10 attempts: timeout.');
  });
});

describe('describeDelivery', () => {
  const failedAttempt = {
    attempt: 3,
    url: 'https://shop.example/hooks',
    status_code: 503,
    error: 'HTTP 503',
    duration_ms: 80,
    created_at: '2026-12-04T10:05:00.000Z',
  };

  it.each([
    [event({ status: 'delivered', attempts: 1 }), 'Delivered to your endpoint.', 'good'],
    [event({ status: 'pending', attempts: 0 }), 'Queued for delivery.', 'neutral'],
    [
      event({ status: 'pending', attempts: 3, deliveries: [failedAttempt] }),
      'Retrying: 3 failed attempts so far. Last attempt: HTTP 503.',
      'warn',
    ],
    [
      event({ status: 'dead', attempts: 12, deliveries: [failedAttempt] }),
      'Not delivered: gave up after 12 attempts. Last attempt: HTTP 503. It can be retried.',
      'bad',
    ],
    [
      event({ status: 'no_endpoint' }),
      'Not sent: no webhook endpoint was set. It can be retried.',
      'warn',
    ],
  ])('describes %#', (item, detail, tone) => {
    expect(describeDelivery(item)).toEqual({ detail, tone });
  });
});
