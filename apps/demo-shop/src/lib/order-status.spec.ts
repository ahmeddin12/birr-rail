import type { PaymentStatus } from '@birr-rail/sdk';
import { describe, expect, it } from 'vitest';
import { isNewer, orderStatusFor } from './order-status';

const STATUSES: PaymentStatus[] = [
  'created',
  'pending',
  'succeeded',
  'failed',
  'expired',
  'refunded',
];

describe('isNewer', () => {
  it('takes any status when the order holds none yet', () => {
    for (const status of STATUSES) expect(isNewer(status, null)).toBe(true);
  });

  it.each([
    ['pending', 'created'],
    ['succeeded', 'pending'],
    ['failed', 'pending'],
    ['failed', 'created'],
    ['expired', 'pending'],
    ['refunded', 'succeeded'],
  ] as const)('%s after %s moves the order on', (next, held) => {
    expect(isNewer(next, held)).toBe(true);
  });

  it.each([
    ['pending', 'succeeded'],
    ['pending', 'pending'],
    ['succeeded', 'succeeded'],
    ['succeeded', 'refunded'],
    ['created', 'pending'],
    ['failed', 'expired'],
  ] as const)('%s after %s is old news, and changes nothing', (next, held) => {
    expect(isNewer(next, held)).toBe(false);
  });
});

describe('orderStatusFor', () => {
  it.each([
    ['created', 'awaiting_payment'],
    ['pending', 'awaiting_payment'],
    ['succeeded', 'paid'],
    ['failed', 'payment_failed'],
    ['expired', 'expired'],
    ['refunded', 'refunded'],
  ] as const)('a %s payment means the order is %s', (payment, order) => {
    expect(orderStatusFor(payment)).toBe(order);
  });
});
