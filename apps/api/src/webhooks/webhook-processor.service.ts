import { amountMinorFromDb } from '@birr-rail/shared';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { WebhookEventStatus } from '../generated/prisma/enums.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import type { ClaimedEvent } from './webhook-queue.service.js';

/** Stored on the event: what processing concluded. Every outcome finishes the event. */
export type WebhookOutcome =
  /** The payment moved to the status the provider reports. */
  | 'applied'
  /** The payment already had that status: a duplicate or a late, out-of-order event. */
  | 'unchanged'
  /** The provider has no final answer yet. A later event, or reconciliation, settles it. */
  | 'still_pending'
  /** The provider reports a status our payment can no longer reach. Needs reconciliation. */
  | 'ignored_illegal_transition'
  | 'no_payment_reference'
  /** Not one of our payments for this provider. */
  | 'payment_not_found'
  /** The provider does not know the payment the webhook names. */
  | 'provider_not_found'
  /** The provider's amount, currency or reference differs from ours. Never applied. */
  | 'verification_mismatch'
  /** The provider says the money is real. Birr Rail is sandbox-only. */
  | 'live_mode_refused';

type Decision =
  | { kind: 'transition'; paymentId: string; to: 'succeeded' | 'failed' }
  | { kind: 'finish'; outcome: WebhookOutcome };

const isPaymentId = (value: string) => z.uuid().safeParse(value).success;

@Injectable()
export class WebhookProcessor {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviders,
    private readonly payments: PaymentsService,
  ) {}

  /**
   * Processes one claimed event in two phases, so no provider call runs inside a transaction:
   * 1. decide: find the payment and ask the provider for the truth, holding no locks;
   * 2. record: one transaction locks the event, applies the transition and marks the event
   *    processed. A crash before the commit leaves nothing behind, so the event is retried. A
   *    crash after it leaves the event finished, so it is never processed again.
   * Throws when it cannot decide (provider unavailable, database down); the worker retries.
   * Returns 'already_processed' when another worker finished the event first.
   */
  async process(event: ClaimedEvent): Promise<WebhookOutcome | 'already_processed'> {
    const decision = await this.decide(event);

    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: WebhookEventStatus }[]>`
        SELECT status FROM provider_webhook_events WHERE id = ${event.id}::uuid FOR UPDATE`;
      if (row?.status !== 'received') {
        return 'already_processed';
      }

      let outcome: WebhookOutcome;
      if (decision.kind === 'transition') {
        const result = await this.payments.transitionWithin(
          tx,
          decision.paymentId,
          decision.to,
          `webhook:${event.provider}:${event.id}`,
        );
        outcome = OUTCOME_OF_TRANSITION[result.outcome];
        if (outcome === 'ignored_illegal_transition') {
          this.logger.error(
            { eventId: event.id, paymentId: decision.paymentId, providerStatus: decision.to },
            'Provider reports a status the payment can no longer reach; needs reconciliation',
          );
        }
      } else {
        outcome = decision.outcome;
      }

      await tx.$executeRaw`
        UPDATE provider_webhook_events
        SET status = 'processed', outcome = ${outcome}, processed_at = now(),
            locked_until = NULL, last_error = NULL
        WHERE id = ${event.id}::uuid`;
      return outcome;
    });
  }

  /** Reads only. The webhook named a payment; the provider's own answer decides what happens. */
  private async decide(event: ClaimedEvent): Promise<Decision> {
    if (event.txRef === null) {
      return { kind: 'finish', outcome: 'no_payment_reference' };
    }
    // Scoped by provider, so one provider's webhook can never move another provider's payment.
    const payment = isPaymentId(event.txRef)
      ? await this.prisma.payment.findFirst({
          where: { id: event.txRef, provider: event.provider },
          select: { id: true, amountMinor: true },
        })
      : null;
    if (payment === null) {
      return { kind: 'finish', outcome: 'payment_not_found' };
    }

    const verified = await this.providers.get(event.provider).verifyPayment(payment.id);
    if (verified.kind === 'not_found') {
      return { kind: 'finish', outcome: 'provider_not_found' };
    }
    if (verified.live) {
      this.logger.error(
        { eventId: event.id, paymentId: payment.id, provider: event.provider },
        'Provider reported a live transaction; Birr Rail is sandbox-only and will not apply it',
      );
      return { kind: 'finish', outcome: 'live_mode_refused' };
    }
    const amountMinor = amountMinorFromDb(payment.amountMinor);
    if (
      verified.txRef !== payment.id ||
      verified.amountMinor !== amountMinor ||
      verified.currency !== 'ETB'
    ) {
      this.logger.error(
        {
          eventId: event.id,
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
      return { kind: 'finish', outcome: 'verification_mismatch' };
    }
    if (verified.status === 'pending') {
      return { kind: 'finish', outcome: 'still_pending' };
    }
    return { kind: 'transition', paymentId: payment.id, to: verified.status };
  }
}

const OUTCOME_OF_TRANSITION = {
  applied: 'applied',
  unchanged: 'unchanged',
  ignored: 'ignored_illegal_transition',
  // Payments are never deleted, so a payment found in decide() is still there.
  not_found: 'payment_not_found',
} as const satisfies Record<string, WebhookOutcome>;
