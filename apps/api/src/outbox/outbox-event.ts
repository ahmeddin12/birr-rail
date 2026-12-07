import { randomUUID } from 'node:crypto';
import type { WebhookEvent, WebhookTestObject } from '@birr-rail/shared';
import type { Payment, Prisma, Refund } from '../generated/prisma/client.js';
import { workContext } from '../logging/work-context.js';
import { toPaymentResponse } from '../payments/payment.response.js';
import { toRefundResponse } from '../refunds/refund.response.js';

/** What a merchant's endpoint receives. The id is stable across retries: merchants dedupe on it. */
export type { WebhookEvent as WebhookEventBody, WebhookTestObject };

/** An event without its id and object, one per kind of event, so type and object stay paired. */
type EventContent = WebhookEvent extends infer Event
  ? Event extends WebhookEvent
    ? Omit<Event, 'id' | 'object'>
    : never
  : never;

function outboxEvent(
  merchantId: string,
  paymentId: string | null,
  content: EventContent,
): Prisma.OutboxEventUncheckedCreateInput {
  const id = randomUUID();
  const body: WebhookEvent = { id: `evt_${id}`, object: 'event', ...content };
  return {
    id,
    merchantId,
    paymentId,
    type: body.type,
    payload: body as unknown as Prisma.InputJsonValue,
    // The request or job run that caused it, so its delivery logs under the same id.
    requestId: workContext()?.requestId ?? null,
  };
}

/** The outbox row announcing a payment's new status, with the payment as it is now. */
export function paymentStatusEvent(payment: Payment): Prisma.OutboxEventUncheckedCreateInput {
  const { status } = payment;
  if (status === 'created') {
    throw new Error('created is where a payment starts, not a change: it is never announced');
  }
  return outboxEvent(payment.merchantId, payment.id, {
    type: `payment.${status}`,
    created_at: payment.updatedAt.toISOString(),
    data: { object: toPaymentResponse(payment) },
  });
}

/** The outbox row announcing a refund's outcome: refund.succeeded or refund.failed. */
export function refundStatusEvent(refund: Refund): Prisma.OutboxEventUncheckedCreateInput {
  const { status } = refund;
  if (status === 'pending') {
    throw new Error('A refund is announced once it settles, never while pending');
  }
  return outboxEvent(refund.merchantId, refund.paymentId, {
    type: `refund.${status}`,
    created_at: refund.updatedAt.toISOString(),
    data: { object: toRefundResponse(refund) },
  });
}

/** A webhook.test event: delivered like any other, so it shows whether the endpoint works. */
export function webhookTestEvent(merchantId: string): Prisma.OutboxEventUncheckedCreateInput {
  return outboxEvent(merchantId, null, {
    type: 'webhook.test',
    created_at: new Date().toISOString(),
    data: {
      object: {
        object: 'webhook_test',
        message: 'A test event from Birr Rail. No payment is involved.',
      },
    },
  });
}
