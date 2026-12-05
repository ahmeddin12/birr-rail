import {
  amountMinorFromDb,
  type Metadata,
  type Payment as PaymentResponse,
} from '@birr-rail/shared';
import type { Payment } from '../generated/prisma/client.js';

/** The public API representation of a payment: snake_case, amounts in integer santim. */
export type { PaymentResponse };

export function toPaymentResponse(payment: Payment): PaymentResponse {
  return {
    id: payment.id,
    object: 'payment',
    status: payment.status,
    amount_minor: amountMinorFromDb(payment.amountMinor),
    currency: 'ETB',
    provider: payment.provider,
    provider_ref: payment.providerRef,
    merchant_reference: payment.merchantReference,
    checkout_url: payment.checkoutUrl,
    return_url: payment.returnUrl,
    // Only PaymentsService.create writes metadata, after createPaymentRequestSchema checked it.
    metadata: payment.metadata as Metadata,
    expires_at: payment.expiresAt?.toISOString() ?? null,
    created_at: payment.createdAt.toISOString(),
    updated_at: payment.updatedAt.toISOString(),
  };
}
