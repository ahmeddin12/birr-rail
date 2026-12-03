import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import {
  type CreatePaymentInput,
  type CreatePaymentResult,
  InvalidWebhookError,
  type ParsedWebhook,
  type PaymentProvider,
  type ProviderTransaction,
  ProviderUnavailableError,
  type RefundInput,
  type RefundResult,
  type TransactionWindow,
  type VerifyPaymentResult,
  type VerifyRefundResult,
  type WebhookRequest,
} from './provider.js';
import { signTimestamped, verifyTimestamped } from './webhook-signature.js';

export const SANDBOX_PROVIDER = 'sandbox';

/**
 * Each payment picks its behaviour with metadata.sandbox_behavior. The default is succeed.
 * decline, unavailable and slow shape the create call; the webhook behaviours shape what the
 * checkout page sends once the customer pays.
 */
export const SANDBOX_BEHAVIORS = [
  'succeed',
  'decline',
  'unavailable',
  'slow',
  'duplicate_webhook',
  'out_of_order',
  'never_confirms',
] as const;

export type SandboxBehavior = (typeof SANDBOX_BEHAVIORS)[number];

export const isSandboxBehavior = (value: unknown): value is SandboxBehavior =>
  (SANDBOX_BEHAVIORS as readonly unknown[]).includes(value);

export type SandboxChargeStatus = 'pending' | 'succeeded' | 'failed';

export interface SandboxCharge {
  txRef: string;
  amountMinor: number;
  status: SandboxChargeStatus;
  behavior: SandboxBehavior;
  /** Where the checkout page sends the customer afterwards, as the merchant asked at create. */
  returnUrl: string | null;
}

export interface SandboxRefund {
  refundId: string;
  txRef: string;
  amountMinor: number;
}

/**
 * created: recorded now. duplicate: this refund id was already recorded, so nothing more is
 * refunded (a provider-side idempotency key). not_refundable: no succeeded charge, or not
 * enough left on it.
 */
export type SandboxRefundOutcome = 'created' | 'duplicate' | 'not_refundable';

/**
 * The fake provider's own records. Kept outside the provider object because the checkout page
 * (API process) and the webhook worker (another process) must see the same charges.
 */
export interface SandboxStore {
  create(charge: Omit<SandboxCharge, 'status'>): Promise<void>;
  find(txRef: string): Promise<SandboxCharge | null>;
  /** Must check and record atomically: concurrent refunds may not exceed the charge. */
  createRefund(refund: SandboxRefund): Promise<SandboxRefundOutcome>;
  findRefund(refundId: string): Promise<SandboxRefund | null>;
  /** Charges created in the window: from inclusive, to exclusive. */
  listCharges(from: Date, to: Date): Promise<SandboxCharge[]>;
}

export const SANDBOX_SIGNATURE_HEADER = 'birr-rail-sandbox-signature';

/** What the sandbox posts to /v1/webhooks/sandbox. data.status is informational and never trusted. */
export interface SandboxWebhookEvent {
  id: string;
  type: 'charge.succeeded' | 'charge.failed';
  created_at: string;
  data: { tx_ref: string; status: SandboxChargeStatus };
}

const sandboxWebhookBody = z.object({
  id: z.string().min(1).max(255),
  type: z.string().max(100),
  data: z.object({ tx_ref: z.string() }),
});

/** Serializes and signs a sandbox webhook. Used by the checkout page and by tests. */
export function signSandboxWebhook(
  event: SandboxWebhookEvent,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { body: string; signature: string } {
  const body = JSON.stringify(event);
  return { body, signature: signTimestamped(secret, body, nowSeconds) };
}

export interface SandboxProviderOptions {
  /** The payment id is appended to form each checkout URL. No trailing slash. */
  checkoutBaseUrl: string;
  /** How long the slow behaviour waits before answering. */
  slowDelayMs: number;
  webhookSecret: string;
  store: SandboxStore;
  /** Unix seconds; replaced in tests of the signature's time window. */
  now?: () => number;
}

/** Birr Rail Sandbox: a fake provider for demos and tests. It never touches real money. */
export class SandboxProvider implements PaymentProvider {
  readonly name = SANDBOX_PROVIDER;

  private readonly now: () => number;

  constructor(private readonly options: SandboxProviderOptions) {
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const behavior = input.metadata.sandbox_behavior ?? 'succeed';
    if (!isSandboxBehavior(behavior)) {
      return {
        kind: 'rejected',
        code: 'sandbox_unknown_behavior',
        message: `Unknown sandbox_behavior. Use one of: ${SANDBOX_BEHAVIORS.join(', ')}.`,
      };
    }
    switch (behavior) {
      case 'decline':
        return {
          kind: 'rejected',
          code: 'sandbox_declined',
          message: 'Declined by Birr Rail Sandbox (sandbox_behavior=decline).',
        };
      case 'unavailable':
        throw new ProviderUnavailableError(
          this.name,
          'simulated outage (sandbox_behavior=unavailable)',
        );
      case 'slow':
        // The charge exists before the slow answer arrives, like a real provider that created
        // the checkout but answered after the caller gave up.
        await this.record(input, behavior);
        await sleep(this.options.slowDelayMs);
        return this.checkoutFor(input);
      default:
        await this.record(input, behavior);
        return this.checkoutFor(input);
    }
  }

  async verifyPayment(txRef: string): Promise<VerifyPaymentResult> {
    let charge: SandboxCharge | null;
    try {
      charge = await this.options.store.find(txRef);
    } catch {
      throw new ProviderUnavailableError(this.name, 'sandbox records unreachable');
    }
    if (charge === null) {
      return { kind: 'not_found' };
    }
    return {
      kind: 'found',
      txRef: charge.txRef,
      status: charge.status,
      amountMinor: charge.amountMinor,
      currency: 'ETB',
      live: false,
    };
  }

  /** Refunds succeed at once, provided the charge succeeded and has enough left. */
  async refund(input: RefundInput): Promise<RefundResult> {
    let outcome: SandboxRefundOutcome;
    try {
      outcome = await this.options.store.createRefund({
        refundId: input.refundId,
        txRef: input.txRef,
        amountMinor: input.amountMinor,
      });
    } catch {
      throw new ProviderUnavailableError(this.name, 'sandbox records unreachable');
    }
    if (outcome === 'not_refundable') {
      return {
        kind: 'rejected',
        code: 'sandbox_not_refundable',
        message: 'The charge did not succeed, or has less left than this refund.',
      };
    }
    return { kind: 'succeeded', providerRef: `sbx_ref_${input.refundId}` };
  }

  async verifyRefund(refundId: string): Promise<VerifyRefundResult> {
    let refund: SandboxRefund | null;
    try {
      refund = await this.options.store.findRefund(refundId);
    } catch {
      throw new ProviderUnavailableError(this.name, 'sandbox records unreachable');
    }
    return refund === null
      ? { kind: 'not_found' }
      : { kind: 'found', status: 'succeeded', amountMinor: refund.amountMinor };
  }

  async listTransactions(window: TransactionWindow): Promise<ProviderTransaction[]> {
    let charges: SandboxCharge[];
    try {
      charges = await this.options.store.listCharges(window.from, window.to);
    } catch {
      throw new ProviderUnavailableError(this.name, 'sandbox records unreachable');
    }
    return charges.map((charge) => ({
      txRef: charge.txRef,
      providerRef: null,
      status: charge.status,
      amountMinor: charge.amountMinor,
      currency: 'ETB',
    }));
  }

  parseWebhook(request: WebhookRequest): ParsedWebhook {
    const signature = request.headers[SANDBOX_SIGNATURE_HEADER];
    if (
      typeof signature !== 'string' ||
      !verifyTimestamped(this.options.webhookSecret, signature, request.rawBody, this.now())
    ) {
      throw new InvalidWebhookError(
        'signature',
        `Missing, expired or invalid ${SANDBOX_SIGNATURE_HEADER}`,
      );
    }

    let json: unknown;
    try {
      json = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new InvalidWebhookError('payload', 'Webhook body is not JSON');
    }
    const parsed = sandboxWebhookBody.safeParse(json);
    if (!parsed.success) {
      throw new InvalidWebhookError('payload', 'Webhook body is not a sandbox event');
    }
    return { eventId: parsed.data.id, eventType: parsed.data.type, txRef: parsed.data.data.tx_ref };
  }

  private async record(input: CreatePaymentInput, behavior: SandboxBehavior): Promise<void> {
    try {
      await this.options.store.create({
        txRef: input.txRef,
        amountMinor: input.amountMinor,
        behavior,
        returnUrl: input.returnUrl,
      });
    } catch {
      // To the caller this is the provider failing mid-request: the outcome is unknown.
      throw new ProviderUnavailableError(this.name, 'sandbox records unreachable');
    }
  }

  private checkoutFor(input: CreatePaymentInput): CreatePaymentResult {
    return {
      kind: 'created',
      providerRef: `sbx_${randomUUID()}`,
      checkoutUrl: `${this.options.checkoutBaseUrl}/${input.txRef}`,
    };
  }
}
