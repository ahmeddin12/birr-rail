import { randomUUID } from 'node:crypto';
import type { Payment, Prisma } from '../generated/prisma/client.js';
import { type PaymentResponse, toPaymentResponse } from '../payments/payment.response.js';

/** What a merchant's endpoint receives. The id is stable across retries: merchants dedupe on it. */
export interface WebhookEventBody {
  id: string;
  object: 'event';
  type: string;
  created_at: string;
  data: { object: PaymentResponse };
}

/** The outbox row announcing a payment's new status, with the payment as it is now. */
export function paymentStatusEvent(payment: Payment): Prisma.OutboxEventUncheckedCreateInput {
  const id = randomUUID();
  const type = `payment.${payment.status}`;
  const body: WebhookEventBody = {
    id: `evt_${id}`,
    object: 'event',
    type,
    created_at: payment.updatedAt.toISOString(),
    data: { object: toPaymentResponse(payment) },
  };
  return {
    id,
    merchantId: payment.merchantId,
    paymentId: payment.id,
    type,
    payload: body as unknown as Prisma.InputJsonValue,
  };
}
