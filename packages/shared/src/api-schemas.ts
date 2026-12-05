import { z } from 'zod';
import { API_ERROR_TYPES, PAYMENT_STATUSES, REFUND_STATUSES } from './api-types.js';

// The response objects as zod schemas, for the OpenAPI document. The API builds its responses
// from the plain types in api-types.ts; type tests keep these schemas identical to them, and an
// e2e test parses real responses with them, so the document cannot describe a response the API
// does not send. Strict: a field the document does not list fails that test.

const time = z.iso.datetime();

const metadataValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const paymentSchema = z.strictObject({
  id: z.uuid(),
  object: z.literal('payment'),
  status: z.enum(PAYMENT_STATUSES),
  amount_minor: z.int().positive().describe('Integer santim: 45050 is 450.50 birr.'),
  currency: z.literal('ETB'),
  provider: z.string(),
  provider_ref: z.string().nullable().describe("The provider's own reference, once it has one."),
  merchant_reference: z.string().nullable(),
  checkout_url: z.string().nullable().describe('Where to send the customer. Set once pending.'),
  return_url: z.string().nullable(),
  metadata: z.record(z.string(), metadataValue),
  expires_at: time.nullable(),
  created_at: time,
  updated_at: time,
});

export const refundSchema = z.strictObject({
  id: z.uuid(),
  object: z.literal('refund'),
  payment_id: z.uuid(),
  status: z.enum(REFUND_STATUSES),
  amount_minor: z.int().positive(),
  currency: z.literal('ETB'),
  reason: z.string().nullable(),
  failure_code: z.string().nullable(),
  created_at: time,
  updated_at: time,
});

/** A cursor page of items, newest first. */
export function pageSchema<Item extends z.ZodType>(item: Item) {
  return z.strictObject({
    object: z.literal('list'),
    data: z.array(item),
    has_more: z.boolean(),
    next_cursor: z.string().nullable().describe('Pass as ?cursor= for the next page.'),
  });
}

export const paymentPageSchema = pageSchema(paymentSchema);

export const apiErrorBodySchema = z.strictObject({
  error: z.strictObject({
    type: z.enum(API_ERROR_TYPES),
    code: z.string().describe('Stable and machine-readable. Branch on this, not on message.'),
    message: z.string(),
    request_id: z.string().describe('Quote it when reporting a problem.'),
    details: z.record(z.string(), z.unknown()).nullable(),
  }),
});
