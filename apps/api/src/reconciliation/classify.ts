import type { PaymentStatus } from '../generated/prisma/enums.js';

/** The provider's side of a payment, as reconciliation sees it. */
export type ProviderSide = 'succeeded' | 'failed' | 'pending' | 'not_found' | 'mismatch' | 'live';

export const RECONCILIATION_KINDS = [
  /** Pending here, paid there: the one case fixed automatically, through transition(). */
  'pending_but_paid',
  /** The auto-fix could not apply (the payment moved on meanwhile). */
  'auto_fix_failed',
  /** Paid at the provider after we failed or expired it: the customer may be owed a refund. */
  'paid_but_closed_locally',
  /** Paid at the provider while still created here (the stuck-payment job's case). */
  'created_but_paid',
  /** Succeeded or refunded here, but the provider has no payment. */
  'succeeded_locally_not_paid',
  /** Pending here, failed there. */
  'pending_locally_failed_at_provider',
  /** Pending here, unknown there. */
  'missing_at_provider',
  /** The provider's amount, currency or reference differ from ours. */
  'record_mismatch',
  /** The provider reports real money. Birr Rail is sandbox-only. */
  'live_transaction',
  /** At the provider, naming a payment we do not have. */
  'unknown_to_us',
] as const;

export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

export interface Classification {
  kind: ReconciliationKind;
  resolution: 'auto_fixed' | 'flagged';
}

/**
 * What to do about one payment, given our status and the provider's. null: the two agree, or
 * the difference is another job's (a created payment the provider never received is the
 * stuck-payment job's). Only one case is fixed automatically; everything else goes to a person.
 */
export function classify(local: PaymentStatus, provider: ProviderSide): Classification | null {
  const flag = (kind: ReconciliationKind): Classification => ({ kind, resolution: 'flagged' });
  const captured = local === 'succeeded' || local === 'refunded';

  switch (provider) {
    case 'mismatch':
      return flag('record_mismatch');
    case 'live':
      return flag('live_transaction');
    case 'succeeded':
      if (local === 'pending') return { kind: 'pending_but_paid', resolution: 'auto_fixed' };
      if (local === 'created') return flag('created_but_paid');
      if (local === 'failed' || local === 'expired') return flag('paid_but_closed_locally');
      return null;
    case 'failed':
      if (captured) return flag('succeeded_locally_not_paid');
      if (local === 'pending') return flag('pending_locally_failed_at_provider');
      return null;
    case 'pending':
      return captured ? flag('succeeded_locally_not_paid') : null;
    case 'not_found':
      if (captured) return flag('succeeded_locally_not_paid');
      if (local === 'pending') return flag('missing_at_provider');
      return null;
  }
}
