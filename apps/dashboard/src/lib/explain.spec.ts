import { describe, expect, it } from 'vitest';
import {
  describeAttempt,
  explainReason,
  explainReconciliationKind,
  explainWebhookOutcome,
  isRefusedOutcome,
} from './explain';

describe('explainReason', () => {
  it.each([
    ['provider_checkout_created', 'The provider opened a checkout for the customer.'],
    [
      'provider_rejected:sandbox_declined',
      'The provider refused the payment when it was created (code sandbox_declined).',
    ],
    [
      'webhook:chapa:3f2b9c1e-0d4a-4c3b-9a7e-1c2d3e4f5a6b',
      'A chapa webhook reported it, and chapa confirmed it when Birr Rail asked.',
    ],
    [
      'expired',
      'The customer did not pay before the checkout expired; the provider had no completed payment.',
    ],
    [
      'expiry_check:paid_at_provider',
      'When it was due to expire, the provider said the customer had paid.',
    ],
    [
      'stuck:not_at_provider',
      'The answer to the create call was lost; the provider never received the payment.',
    ],
    [
      'reconciliation:9a7e1c2d-3e4f-4a6b-8c1d-0d4a4c3b9a7e',
      'Reconciliation found the customer had paid at the provider, and applied it.',
    ],
    ['refund:0d4a4c3b-9a7e-4c3b-9a7e-1c2d3e4f5a6b', 'Refunded in full.'],
  ])('explains %s', (reason, text) => {
    expect(explainReason(reason)).toBe(text);
  });

  it('shows an unknown reason as it is rather than hide it', () => {
    expect(explainReason('manual_fix_by_ops')).toBe('manual_fix_by_ops');
  });
});

describe('explainWebhookOutcome', () => {
  it('explains known outcomes and says when processing has not happened yet', () => {
    expect(explainWebhookOutcome('verification_mismatch')).toMatch(/^Refused/);
    expect(explainWebhookOutcome('unchanged')).toMatch(/^No change/);
    expect(explainWebhookOutcome(null)).toBe('Waiting to be processed.');
    expect(explainWebhookOutcome('something_new')).toBe('something_new');
  });

  it('calls only real refusals refused', () => {
    expect(isRefusedOutcome('verification_mismatch')).toBe(true);
    expect(isRefusedOutcome('live_mode_refused')).toBe(true);
    expect(isRefusedOutcome('unchanged')).toBe(false);
    expect(isRefusedOutcome(null)).toBe(false);
  });
});

describe('explainReconciliationKind', () => {
  it('explains the kinds a person must act on', () => {
    expect(explainReconciliationKind('paid_but_closed_locally')).toMatch(/owed a refund/);
    expect(explainReconciliationKind('brand_new_kind')).toBe('brand_new_kind');
  });
});

describe('describeAttempt', () => {
  it('shows the status code when there was a response, the error when there was none', () => {
    expect(describeAttempt({ status_code: 503, error: 'HTTP 503' })).toBe('HTTP 503');
    expect(describeAttempt({ status_code: null, error: 'timed out after 10 s' })).toBe(
      'timed out after 10 s',
    );
    expect(describeAttempt({ status_code: null, error: null })).toBe('No response');
  });
});
