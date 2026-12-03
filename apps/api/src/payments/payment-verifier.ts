import { ProviderUnavailableError } from '@birr-rail/provider-kit';
import { amountMinorFromDb } from '@birr-rail/shared';
import { Injectable, Logger } from '@nestjs/common';
import { PaymentProviders } from '../providers/payment-providers.js';

/** What the provider says about one of our payments, after checking it is really ours. */
export type ProviderVerdict =
  | { kind: 'status'; status: 'pending' | 'succeeded' | 'failed' }
  /** The provider has no record of it. */
  | { kind: 'not_found' }
  /** Its reference, amount or currency differ from ours. Never act on it. Logged. */
  | { kind: 'mismatch' }
  /** The provider says the money is real. Birr Rail is sandbox-only. Logged. */
  | { kind: 'live' };

export interface VerifiablePayment {
  id: string;
  provider: string;
  amountMinor: bigint;
}

/**
 * Asks a payment's provider for its status and checks the answer belongs to this payment: the
 * one place that decides whether a provider's answer may be acted on. Used by the webhook
 * worker and the scheduled jobs. Throws ProviderUnavailableError when the provider gives no
 * usable answer; callers then try again later.
 */
@Injectable()
export class PaymentVerifier {
  private readonly logger = new Logger(PaymentVerifier.name);

  constructor(private readonly providers: PaymentProviders) {}

  async check(
    payment: VerifiablePayment,
    context: Record<string, unknown> = {},
  ): Promise<ProviderVerdict> {
    const provider = this.providers.find(payment.provider);
    if (provider === undefined) {
      // e.g. Chapa switched off since the payment was made: no answer for now, not an error
      // that should stop a job from handling every other payment.
      throw new ProviderUnavailableError(payment.provider, 'not enabled on this deployment');
    }
    const verified = await provider.verifyPayment(payment.id);
    if (verified.kind === 'not_found') {
      return { kind: 'not_found' };
    }
    if (verified.live) {
      this.logger.error(
        { ...context, paymentId: payment.id, provider: payment.provider },
        'Provider reported a live transaction; Birr Rail is sandbox-only and will not apply it',
      );
      return { kind: 'live' };
    }
    const amountMinor = amountMinorFromDb(payment.amountMinor);
    if (
      verified.txRef !== payment.id ||
      verified.amountMinor !== amountMinor ||
      verified.currency !== 'ETB'
    ) {
      this.logger.error(
        {
          ...context,
          paymentId: payment.id,
          expected: { amountMinor, currency: 'ETB' },
          reported: {
            txRef: verified.txRef,
            amountMinor: verified.amountMinor,
            currency: verified.currency,
          },
        },
        'Provider record does not match the payment; not applied',
      );
      return { kind: 'mismatch' };
    }
    return { kind: 'status', status: verified.status };
  }
}
