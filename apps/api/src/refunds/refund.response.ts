import { amountMinorFromDb } from '@birr-rail/shared';
import type { Refund } from '../generated/prisma/client.js';
import type { RefundStatus } from '../generated/prisma/enums.js';

/** The public API representation of a refund. */
export interface RefundResponse {
  id: string;
  object: 'refund';
  payment_id: string;
  status: RefundStatus;
  amount_minor: number;
  currency: 'ETB';
  reason: string | null;
  failure_code: string | null;
  created_at: string;
  updated_at: string;
}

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
