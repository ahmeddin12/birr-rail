import { z } from 'zod';
import { amountMinorSchema } from './money.js';

/** Body of POST /v1/payments/:id/refunds. Whether that much is left is checked by the API. */
export const createRefundRequestSchema = z.strictObject({
  /** Santim to refund. Omitted: everything not refunded yet. */
  amount_minor: amountMinorSchema.optional(),
  reason: z.string().min(1).max(500).optional(),
});

export type CreateRefundRequest = z.output<typeof createRefundRequestSchema>;
