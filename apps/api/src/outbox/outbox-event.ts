import { randomUUID } from 'node:crypto';
import type { Payment, Prisma, Refund } from '../generated/prisma/client.js';
import { type PaymentResponse, toPaymentResponse } from '../payments/payment.response.js';
import { type RefundResponse, toRefundResponse } from '../refunds/refund.response.js';

/** What a merchant's endpoint receives. The id is stable across retries: merchants dedupe on it. */
export interface WebhookEventBody {
  id: string;
  object: 'event';
  type: string;
  created_at: string;
  data: { object: PaymentResponse | RefundResponse };
}

function outboxEvent(
  merchantId: string,
  paymentId: string,
  type: string,
  createdAt: Date,
  object: PaymentResponse | RefundResponse,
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
