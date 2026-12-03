import { describe, expect, it } from 'vitest';
import { PaymentStatus } from '../generated/prisma/enums.js';
import { type ProviderSide, classify } from './classify.js';

// The specification, written out independently of classify.ts on purpose: local status,
// provider side, expected outcome. "ok" means the two agree, or it is another job's case.
const EXPECTED: Record<PaymentStatus, Record<ProviderSide, string>> = {
  created: {
    succeeded: 'flagged:created_but_paid',
    failed: 'ok',
    pending: 'ok',
    not_found: 'ok',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
  pending: {
    succeeded: 'auto_fixed:pending_but_paid',
    failed: 'flagged:pending_locally_failed_at_provider',
    pending: 'ok',
    not_found: 'flagged:missing_at_provider',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
  succeeded: {
    succeeded: 'ok',
    failed: 'flagged:succeeded_locally_not_paid',
    pending: 'flagged:succeeded_locally_not_paid',
    not_found: 'flagged:succeeded_locally_not_paid',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
  failed: {
    succeeded: 'flagged:paid_but_closed_locally',
    failed: 'ok',
    pending: 'ok',
    not_found: 'ok',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
  expired: {
    succeeded: 'flagged:paid_but_closed_locally',
    failed: 'ok',
    pending: 'ok',
    not_found: 'ok',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
  refunded: {
    succeeded: 'ok',
    failed: 'flagged:succeeded_locally_not_paid',
    pending: 'flagged:succeeded_locally_not_paid',
    not_found: 'flagged:succeeded_locally_not_paid',
    mismatch: 'flagged:record_mismatch',
    live: 'flagged:live_transaction',
  },
};

const cases = Object.values(PaymentStatus).flatMap((local) =>
  (Object.keys(EXPECTED[local]) as ProviderSide[]).map(
    (provider) => [local, provider, EXPECTED[local][provider]] as const,
  ),
);

describe('classify', () => {
  it('covers every local status against every provider answer: 36 cases', () => {
    expect(cases).toHaveLength(36);
  });

  it.each(cases)('local %s, provider %s → %s', (local, provider, expected) => {
    const result = classify(local, provider);
    expect(result === null ? 'ok' : `${result.resolution}:${result.kind}`).toBe(expected);
  });

  it('fixes exactly one case automatically', () => {
    const autoFixed = cases.filter(
      ([local, provider]) => classify(local, provider)?.resolution === 'auto_fixed',
    );
    expect(autoFixed.map(([local, provider]) => `${local}/${provider}`)).toEqual([
      'pending/succeeded',
    ]);
  });
});
