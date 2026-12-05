import {
  PAYMENT_STATUSES,
  type PaymentStatus,
  REFUND_STATUSES,
  type RefundStatus,
} from '@birr-rail/shared';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  PaymentStatus as DbPaymentStatus,
  RefundStatus as DbRefundStatus,
} from '../generated/prisma/enums.js';

// The response builders only check that every database status is a public one. These check the
// other way too: a status in the public contract that the database cannot hold is drift as well.
describe('the public statuses', () => {
  it('are exactly the payment statuses the database has', () => {
    expectTypeOf<DbPaymentStatus>().toEqualTypeOf<PaymentStatus>();
    expect(PAYMENT_STATUSES.toSorted()).toEqual(Object.values(DbPaymentStatus).toSorted());
  });

  it('are exactly the refund statuses the database has', () => {
    expectTypeOf<DbRefundStatus>().toEqualTypeOf<RefundStatus>();
    expect(REFUND_STATUSES.toSorted()).toEqual(Object.values(DbRefundStatus).toSorted());
  });
});
