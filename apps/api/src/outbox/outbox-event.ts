import { randomUUID } from 'node:crypto';
import type { Payment, Prisma, Refund } from '../generated/prisma/client.js';
import { type PaymentResponse, toPaymentResponse } from '../payments/payment.response.js';
import { type RefundResponse, toRefundResponse } from '../refunds/refund.response.js';

/** The object of a webhook.test event, sent when a merchant asks to check their endpoint. */
export interface WebhookTestObject {
  object: 'webhook_test';
  message: string;
}

/** What a merchant's endpoint receives. The id is stable across retries: merchants dedupe on it. */
export interface WebhookEventBody {
  id: string;
  object: 'event';
  type: string;
  created_at: string;
  data: { object: PaymentResponse | RefundResponse | WebhookTestObject };
}

function outboxEvent(
  merchantId: string,
  paymentId: string | null,
  type: string,
  createdAt: Date,
  object: WebhookEventBody['data']['object'],
): Prisma.OutboxEventUncheckedCreateInput {
  const id = randomUUID();
  const body: WebhookEventBody = {
    id: `evt_${id}`,
    object: 'event',
    type,
    created_at: createdAt.toISOString(),
    data: { object },
  };
  return { id, merchantId, paymentId, type, payload: body as unknown as Prisma.InputJsonValue };
}

/** The outbox row announcing a payment's new status, with the payment as it is now. */
export function paymentStatusEvent(payment: Payment): Prisma.OutboxEventUncheckedCreateInput {
  return outboxEvent(
    payment.merchantId,
    payment.id,
    `payment.${payment.status}`,
    payment.updatedAt,
    toPaymentResponse(payment),
  );
}

/** The outbox row announcing a refund's outcome: refund.succeeded or refund.failed. */
export function refundStatusEvent(refund: Refund): Prisma.OutboxEventUncheckedCreateInput {
  return outboxEvent(
    refund.merchantId,
    refund.paymentId,
    `refund.${refund.status}`,
    refund.updatedAt,
    toRefundResponse(refund),
  );
}

/** A webhook.test event: delivered like any other, so it shows whether the endpoint works. */
export function webhookTestEvent(merchantId: string): Prisma.OutboxEventUncheckedCreateInput {
  return outboxEvent(merchantId, null, 'webhook.test', new Date(), {
    object: 'webhook_test',
    message: 'A test event from Birr Rail. No payment is involved.',
  });
}
