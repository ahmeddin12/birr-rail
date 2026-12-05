// Plain words for the codes the API records, so a person who did not build Birr Rail can tell
// why a payment ended where it did. Unknown codes are shown as they are, never hidden.

/** Why a payment changed status: the reason recorded with each change. */
export function explainReason(reason: string): string {
  const [kind = '', detail = ''] = reason.split(':');
  switch (kind) {
    case 'provider_checkout_created':
      return 'The provider opened a checkout for the customer.';
    case 'provider_rejected':
      return `The provider refused the payment when it was created (code ${detail}).`;
    case 'webhook':
      return `A ${detail} webhook reported it, and ${detail} confirmed it when Birr Rail asked.`;
    case 'expired':
      return 'The customer did not pay before the checkout expired; the provider had no completed payment.';
    case 'expiry_check':
      return detail === 'paid_at_provider'
        ? 'When it was due to expire, the provider said the customer had paid.'
        : 'When it was due to expire, the provider said the payment had failed.';
    case 'stuck':
      return `The answer to the create call was lost; ${STUCK[detail] ?? `the provider answered ${detail}`}.`;
    case 'reconciliation':
      return 'Reconciliation found the customer had paid at the provider, and applied it.';
    case 'refund':
      return 'Refunded in full.';
    default:
      return reason;
  }
}

const STUCK: Record<string, string> = {
  not_at_provider: 'the provider never received the payment',
  failed_at_provider: 'the provider said it failed',
  pending_at_provider: 'the provider had it waiting for the customer',
  paid_at_provider: 'the provider said the customer had paid',
};

const OUTCOMES: Record<string, string> = {
  applied: 'Applied: the provider confirmed this status.',
  unchanged: 'No change: the payment already had this status (a repeated or late webhook).',
  still_pending: 'No change yet: the provider has no final answer.',
  ignored_illegal_transition:
    'Ignored: the payment can no longer move to this status. Reconciliation will flag it.',
  no_payment_reference: 'Ignored: the webhook named no payment.',
  payment_not_found: 'Ignored: not a payment of this merchant at this provider.',
  provider_not_found: 'Ignored: the provider does not know this payment.',
  verification_mismatch:
    "Refused: the provider's amount, currency or reference does not match the payment.",
  live_mode_refused: 'Refused: the provider reported real money. Birr Rail is sandbox-only.',
};

/** What processing concluded about a webhook from the provider. */
export function explainWebhookOutcome(outcome: string | null): string {
  if (outcome === null) return 'Waiting to be processed.';
  return OUTCOMES[outcome] ?? outcome;
}

/** Outcomes that mean the provider's message was refused, not just repeated or early. */
export function isRefusedOutcome(outcome: string | null): boolean {
  return outcome === 'verification_mismatch' || outcome === 'live_mode_refused';
}

const RECONCILIATION_KINDS: Record<string, string> = {
  pending_but_paid: 'Pending here, paid at the provider: fixed automatically',
  auto_fix_failed: 'Pending here, paid at the provider, but the fix could not be applied',
  paid_but_closed_locally:
    'Paid at the provider after it failed or expired here: the customer may be owed a refund',
  created_but_paid: 'Still created here, paid at the provider',
  succeeded_locally_not_paid: 'Succeeded here, but the provider has no payment',
  pending_locally_failed_at_provider: 'Pending here, failed at the provider',
  missing_at_provider: 'Pending here, unknown to the provider',
  record_mismatch: "The provider's amount, currency or reference differs",
  live_transaction: 'The provider reports real money',
  unknown_to_us: 'At the provider, naming no payment of ours',
};

/** What a reconciliation item means. */
export function explainReconciliationKind(kind: string): string {
  return RECONCILIATION_KINDS[kind] ?? kind;
}

/** One delivery attempt's result: "HTTP 503", or the error when no response came. */
export function describeAttempt(attempt: {
  status_code: number | null;
  error: string | null;
}): string {
  if (attempt.status_code !== null) return `HTTP ${attempt.status_code}`;
  return attempt.error ?? 'No response';
}
