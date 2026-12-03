/** What Birr Rail asks a provider for. Amounts are integer santim; adapters convert if they must. */
export interface CreatePaymentInput {
  /** Our payment id, sent as the provider's transaction reference so both sides share one key. */
  txRef: string;
  amountMinor: number;
  returnUrl: string | null;
  metadata: Readonly<Record<string, unknown>>;
}

export type CreatePaymentResult =
  /** providerRef is null when the provider assigns its own reference only once the customer pays. */
  | { kind: 'created'; providerRef: string | null; checkoutUrl: string }
  /** A definite refusal: the provider will never process this payment, so marking it failed is safe. */
  | { kind: 'rejected'; code: string; message: string };

/** A payment's state as the provider reports it when asked directly. The only status Birr Rail trusts. */
export type VerifyPaymentResult =
  | {
      kind: 'found';
      txRef: string;
      status: 'pending' | 'succeeded' | 'failed';
      amountMinor: number;
      currency: string;
      /** True unless the provider says the transaction is in test mode. Birr Rail refuses live ones. */
      live: boolean;
    }
  | { kind: 'not_found' };

export interface RefundInput {
  /** Our refund id, sent as the provider's reference for it, so a retried request cannot refund twice. */
  refundId: string;
  /** The payment's tx_ref: our payment id. */
  txRef: string;
  amountMinor: number;
  reason: string | null;
}

export type RefundResult =
  | { kind: 'succeeded'; providerRef: string | null }
  /** Accepted, still being processed. verifyRefund() reports the outcome later. */
  | { kind: 'pending'; providerRef: string | null }
  /** A definite refusal: no money moved, so marking the refund failed is safe. */
  | { kind: 'rejected'; code: string; message: string };

export type VerifyRefundResult =
  | { kind: 'found'; status: 'pending' | 'succeeded' | 'failed'; amountMinor: number }
  | { kind: 'not_found' };

/** One transaction as the provider lists it, for reconciliation. */
export interface ProviderTransaction {
  /** Our payment id, if the provider's list includes it. Without it, the item cannot be matched. */
  txRef: string | null;
  /** The provider's own reference. */
  providerRef: string | null;
  status: 'pending' | 'succeeded' | 'failed';
  amountMinor: number;
  currency: string;
}

export interface TransactionWindow {
  from: Date;
  to: Date;
}

/** An inbound webhook exactly as received. Signatures cover these bytes, not re-serialized JSON. */
export interface WebhookRequest {
  /** As Node delivers them: names lower-cased, repeated headers as arrays. */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  rawBody: Buffer;
}

/**
 * A webhook whose signature checked out. It only says which payment to look at. The status it
 * claims is never used: the processor asks the provider with verifyPayment() instead.
 */
export interface ParsedWebhook {
  /** The same for every delivery of one event, so retries and duplicates collapse into one row. */
  eventId: string;
  /** The provider's event name, kept for logs and audit. */
  eventType: string;
  /** Our payment id as the provider echoes it, or null for events that are not about a payment. */
  txRef: string | null;
}

/**
 * The provider's answer is unknown: a timeout, a 5xx or a network error. The payment may or may
 * not exist on the provider's side, so callers must NOT mark it failed. It is resolved later by
 * asking the provider.
 */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: string,
    reason: string,
  ) {
    super(`${provider} unavailable: ${reason}`);
    this.name = 'ProviderUnavailableError';
  }
}

/** A webhook that must not be stored: the signature does not match, or the signed body is unusable. */
export class InvalidWebhookError extends Error {
  constructor(
    readonly reason: 'signature' | 'payload',
    message: string,
  ) {
    super(message);
    this.name = 'InvalidWebhookError';
  }
}

/** One adapter per provider. Adapters return normalized types only; provider formats stay inside. */
export interface PaymentProvider {
  readonly name: string;
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  /** Asks the provider directly. Throws ProviderUnavailableError when it gives no usable answer. */
  verifyPayment(txRef: string): Promise<VerifyPaymentResult>;
  /** Checks the signature over the raw bytes, then extracts ids. Throws InvalidWebhookError. */
  parseWebhook(request: WebhookRequest): ParsedWebhook;
  /** Returns money to the customer. Throws ProviderUnavailableError when the outcome is unknown. */
  refund(input: RefundInput): Promise<RefundResult>;
  /** Asks the provider about a refund by our refund id. */
  verifyRefund(refundId: string): Promise<VerifyRefundResult>;
  /**
   * Every transaction the provider has in the window, all pages. Throws
   * ProviderUnavailableError when it cannot give the full list.
   */
  listTransactions(window: TransactionWindow): Promise<ProviderTransaction[]>;
}
