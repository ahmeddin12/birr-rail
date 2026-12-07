import type { PaymentStatus } from '@birr-rail/sdk';

export const ORDER_STATUSES = [
  'awaiting_payment',
  'paid',
  'payment_failed',
  'expired',
  'refunded',
  /** Creating the payment failed without a clear answer: it may or may not exist. */
  'payment_unknown',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Where each status sits in a payment's life. Birr Rail's statuses only move forward (created,
 * then pending, then succeeded, failed or expired, and a succeeded one may become refunded), so
 * a status at a lower stage than the one the shop holds is old news: a late webhook, or an
 * answer read before a newer one was. Clock-free, unlike comparing timestamps.
 */
const STAGE: Readonly<Record<PaymentStatus, number>> = {
  created: 0,
  pending: 1,
  succeeded: 2,
  failed: 2,
  expired: 2,
  refunded: 3,
};

/** Whether a payment status read from Birr Rail moves the order on from what it holds. */
export function isNewer(next: PaymentStatus, held: PaymentStatus | null): boolean {
  return held === null || STAGE[next] > STAGE[held];
}

export function orderStatusFor(payment: PaymentStatus): OrderStatus {
  switch (payment) {
    case 'created':
    case 'pending':
      return 'awaiting_payment';
    case 'succeeded':
      return 'paid';
    case 'failed':
      return 'payment_failed';
    case 'expired':
      return 'expired';
    case 'refunded':
      return 'refunded';
  }
}

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  awaiting_payment: 'Awaiting payment',
  paid: 'Paid',
  payment_failed: 'Payment failed',
  expired: 'Expired',
  refunded: 'Refunded',
  payment_unknown: 'Payment outcome unknown',
};
