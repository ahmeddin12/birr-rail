import { randomUUID } from 'node:crypto';
import type {
  CreatePaymentParams,
  Page,
  Payment,
  PaymentStatus,
} from '@birr-rail/shared/api-types';
import type { Transport } from './transport.js';

export interface CreateOptions {
  /**
   * Identifies this create, so a repeat returns the first result instead of making a second
   * object. Defaults to a fresh UUID per call, reused on the SDK's own retries. Pass your own,
   * such as your order id, to stay safe across process restarts and your own retries too.
   */
  idempotencyKey?: string;
}

export interface ListPaymentsParams {
  /** 1 to 100. The API's default is 20. */
  limit?: number;
  /** next_cursor from the previous page. */
  cursor?: string;
  status?: PaymentStatus;
  /** Created at or after this time. A string needs a zone, e.g. 2026-12-05T00:00:00+03:00. */
  created_from?: Date | string;
  /** Created before this time. */
  created_to?: Date | string;
  /** Your own reference, matched exactly. */
  merchant_reference?: string;
}

/** An id as one URL path segment, so "a/b" can never reach a different route. */
export function pathSegment(id: string): string {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError('Expected an id: a non-empty string.');
  }
  return encodeURIComponent(id);
}

function isoTime(time: Date | string | undefined): string | undefined {
  return time instanceof Date ? time.toISOString() : time;
}

export class Payments {
  constructor(private readonly transport: Transport) {}

  /** Creates a payment. Send the customer to checkout_url once it is pending. */
  create(params: CreatePaymentParams, options: CreateOptions = {}): Promise<Payment> {
    return this.transport.request({
      method: 'POST',
      path: '/v1/payments',
      body: params,
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
    });
  }

  /** The payment as it is now. Use this, not a webhook's copy, to decide what to do next. */
  retrieve(id: string): Promise<Payment> {
    return this.transport.request({ method: 'GET', path: `/v1/payments/${pathSegment(id)}` });
  }

  /** One page, newest first. Pass next_cursor as cursor for the next one. */
  list(params: ListPaymentsParams = {}): Promise<Page<Payment>> {
    return this.transport.request({
      method: 'GET',
      path: '/v1/payments',
      query: {
        limit: params.limit === undefined ? undefined : String(params.limit),
        cursor: params.cursor,
        status: params.status,
        created_from: isoTime(params.created_from),
        created_to: isoTime(params.created_to),
        merchant_reference: params.merchant_reference,
      },
    });
  }
}
