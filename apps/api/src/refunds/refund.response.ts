import { amountMinorFromDb, type Refund as RefundResponse } from '@birr-rail/shared';
import type { Refund } from '../generated/prisma/client.js';

/** The public API representation of a refund. */
export type { RefundResponse };

export function toRefundResponse(refund: Refund): RefundResponse {
  return {
    id: refund.id,
    object: 'refund',
    payment_id: refund.paymentId,
    status: refund.status,
    amount_minor: amountMinorFromDb(refund.amountMinor),
    currency: 'ETB',
    reason: refund.reason,
    failure_code: refund.failureCode,
    created_at: refund.createdAt.toISOString(),
    updated_at: refund.updatedAt.toISOString(),
  };
}
