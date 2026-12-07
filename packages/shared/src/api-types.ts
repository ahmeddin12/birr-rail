// The objects the public API sends and accepts, as plain types: the one contract the API, the
// Console and the SDK share. Nothing here is imported at runtime except two status lists, and
// nothing here imports anything, so the SDK can inline this file into its published type
// declarations without pulling in zod. Amounts are integer santim; times are ISO 8601 in UTC.

export const PAYMENT_STATUSES = [
  'created',
  'pending',
  'succeeded',
  'failed',
  'expired',
  'refunded',
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;

export type RefundStatus = (typeof REFUND_STATUSES)[number];

export type MetadataValue = string | number | boolean | null;

/** Up to 20 keys of your own, stored with the payment and returned as sent. */
export type Metadata = Record<string, MetadataValue>;

export interface Payment {
  id: string;
  object: 'payment';
  status: PaymentStatus;
  amount_minor: number;
  currency: 'ETB';
  provider: string;
  /** The provider's own reference for the payment, once it has one. */
  provider_ref: string | null;
  merchant_reference: string | null;
  /** Where to send the customer to pay. Set once the payment is pending. */
  checkout_url: string | null;
  return_url: string | null;
  metadata: Metadata;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Refund {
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

/** A cursor page, newest first. Pass next_cursor back as ?cursor= for the next page. */
export interface Page<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
  /** Null on the last page. */
  next_cursor: string | null;
}

export const API_ERROR_TYPES = [
  'invalid_request_error',
  'authentication_error',
  // Authenticated, but this credential may not do this.
  'permission_error',
  'not_found_error',
  'idempotency_error',
  // Too many requests: wait Retry-After seconds.
  'rate_limit_error',
  'api_error',
] as const;

export type ApiErrorType = (typeof API_ERROR_TYPES)[number];

/** The body of every error response. */
export interface ApiErrorBody {
  error: {
    type: ApiErrorType;
    code: string;
    message: string;
    request_id: string;
    details: Record<string, unknown> | null;
  };
}

/** Body of POST /v1/payments as a client writes it. The API fills in what is left out. */
export interface CreatePaymentParams {
  amount_minor: number;
  currency?: 'ETB';
  provider?: 'sandbox' | 'chapa';
  merchant_reference?: string;
  return_url?: string;
  metadata?: Metadata;
}

/** Body of POST /v1/payments/:id/refunds. Without amount_minor, refunds what is left. */
export interface CreateRefundParams {
  amount_minor?: number;
  reason?: string;
}

/** The object of a webhook.test event, sent when a merchant asks to check their endpoint. */
export interface WebhookTestObject {
  object: 'webhook_test';
  message: string;
}

interface EventOf<Type extends string, DataObject> {
  /** The same on every delivery of this event: dedupe on it. */
  id: string;
  object: 'event';
  type: Type;
  created_at: string;
  /** The object as it was when the event happened, which may be older than it is now. */
  data: { object: DataObject };
}

/** A payment is announced when its status changes, so never as created. */
export type PaymentEventType = `payment.${Exclude<PaymentStatus, 'created'>}`;

/** A refund is announced once it settles. */
export type RefundEventType = `refund.${Exclude<RefundStatus, 'pending'>}`;

/** What a merchant's webhook endpoint receives. Narrow on type to get the object's type. */
export type WebhookEvent =
  | EventOf<PaymentEventType, Payment>
  | EventOf<RefundEventType, Refund>
  | EventOf<'webhook.test', WebhookTestObject>;

export type WebhookEventType = WebhookEvent['type'];
