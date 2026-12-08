import type { CreatePaymentRequest } from '@birr-rail/shared';
import { type CreatePaymentResult, ProviderUnavailableError } from '@birr-rail/provider-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import type { Payment, Prisma } from '../generated/prisma/client.js';
import type { PaymentStatus } from '../generated/prisma/enums.js';
import { LedgerService, paymentCapturedPosting } from '../ledger/ledger.service.js';
import { paymentStatusEvent } from '../outbox/outbox-event.js';
import { type Cursor, afterCursor } from '../pagination/cursor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { canTransition } from './payment-state.js';
import { setWorkPayment } from '../logging/work-context.js';

export type TransitionResult =
  /** Done; `payment` is the row as the change left it. */
  | {
      outcome: 'applied';
      from: PaymentStatus;
      to: PaymentStatus;
      version: number;
      payment: Payment;
    }
  /** Already in the requested status: a repeat, e.g. a redelivered webhook. Not an error. */
  | { outcome: 'unchanged'; current: PaymentStatus }
  /** The move is not allowed from the current status. Logged, never applied. */
  | { outcome: 'ignored'; current: PaymentStatus }
  | { outcome: 'not_found' };

/**
 * Provider data recorded together with a status change, so the merchant's event includes it.
 * Values are set, never cleared: leaving one out, or passing null, keeps what is stored.
 */
export interface PaymentChanges {
  providerRef?: string | null;
  checkoutUrl?: string | null;
}

export type CreatePaymentOutcome =
  /** The provider answered; the payment is now pending (checkout ready) or failed (refused). */
  | { kind: 'processed'; payment: Payment }
  /** The provider's answer is unknown. The payment stays created until it is resolved later. */
  | { kind: 'provider_unavailable'; paymentId: string };

export interface PaymentFilters {
  status?: PaymentStatus;
  /** Inclusive. */
  createdFrom?: Date;
  /** Exclusive. */
  createdTo?: Date;
  /** Exact match: merchants look up their own order ids. */
  merchantReference?: string;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviders,
    private readonly ledger: LedgerService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Scoped by merchant: another merchant's payment is indistinguishable from a missing one. */
  findForMerchant(merchantId: string, paymentId: string): Promise<Payment | null> {
    return this.prisma.payment.findFirst({ where: { id: paymentId, merchantId } });
  }

  /** The merchant's payments matching the filters, newest first, for cursor pages. */
  list(
    merchantId: string,
    filters: PaymentFilters,
    cursor: Cursor | null,
    take: number,
  ): Promise<Payment[]> {
    return this.prisma.payment.findMany({
      where: {
        merchantId,
        status: filters.status,
        merchantReference: filters.merchantReference,
        createdAt: { gte: filters.createdFrom, lt: filters.createdTo },
        ...afterCursor(cursor, 'createdAt'),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  /**
   * Creates a payment in three steps, never holding a transaction while the provider works:
   * 1. insert it as created and commit, 2. call the provider with our id as its tx_ref,
   * 3. record the answer through transition().
   */
  async create(merchantId: string, request: CreatePaymentRequest): Promise<CreatePaymentOutcome> {
    const payment = await this.prisma.payment.create({
      data: {
        merchantId,
        amountMinor: BigInt(request.amount_minor),
        provider: request.provider,
        merchantReference: request.merchant_reference ?? null,
        returnUrl: request.return_url ?? null,
        metadata: request.metadata,
        expiresAt: new Date(Date.now() + this.env.BIRRRAIL_PAYMENT_TTL_MINUTES * 60_000),
      },
    });
    setWorkPayment(payment.id);

    let result: CreatePaymentResult;
    try {
      result = await this.providers.get(payment.provider).createPayment({
        txRef: payment.id,
        amountMinor: request.amount_minor,
        returnUrl: payment.returnUrl,
        metadata: request.metadata,
      });
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) {
        throw error;
      }
      // The provider may have the payment. Marking it failed and then receiving the money would
      // be the worst outcome, so it stays created for the stuck-payment job to resolve.
      this.logger.warn(
        { paymentId: payment.id, provider: error.provider, reason: error.message },
        'Provider outcome unknown; payment left as created',
      );
      return { kind: 'provider_unavailable', paymentId: payment.id };
    }

    let transitioned: TransitionResult;
    if (result.kind === 'created') {
      const { providerRef, checkoutUrl } = result;
      transitioned = await this.prisma.$transaction((tx) =>
        this.transitionWithin(tx, payment.id, 'pending', 'provider_checkout_created', {
          providerRef,
          checkoutUrl,
        }),
      );
    } else {
      transitioned = await this.transition(
        payment.id,
        'failed',
        `provider_rejected:${result.code}`,
      );
    }

    return {
      kind: 'processed',
      // The transition already holds the row as it left it. Reading it again only if something
      // else moved the payment first, which nothing should have this early.
      payment:
        transitioned.outcome === 'applied'
          ? transitioned.payment
          : await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
    };
  }

  /**
   * The only way a payment's status may change. Internal callers only (webhook worker, jobs);
   * merchant-facing code must load the payment scoped to the merchant before calling this.
   */
  transition(paymentId: string, to: PaymentStatus, reason: string): Promise<TransitionResult> {
    return this.prisma.$transaction((tx) => this.transitionWithin(tx, paymentId, to, reason));
  }

  /**
   * transition() inside a transaction the caller controls, so related writes commit or roll back
   * together with the status change.
   *
   * Locks the row so concurrent callers queue up, checks the move is allowed, updates status,
   * version and any provider data in `changes`, appends the history row, the merchant's outbox
   * event and, for a success, the ledger posting. Never call a provider while it is open.
   */
  async transitionWithin(
    tx: Prisma.TransactionClient,
    paymentId: string,
    to: PaymentStatus,
    reason: string,
    changes: PaymentChanges = {},
  ): Promise<TransitionResult> {
    // FOR UPDATE: a second caller blocks here until the first commits, then reads its result.
    const [current] = await tx.$queryRaw<{ status: PaymentStatus; version: number }[]>`
      SELECT status, version FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
    if (current === undefined) {
      return { outcome: 'not_found' };
    }

    if (current.status === to) {
      return { outcome: 'unchanged', current: current.status };
    }
    if (!canTransition(current.status, to)) {
      this.logger.warn(
        { paymentId, from: current.status, to, reason },
        'Ignored illegal payment status change',
      );
      return { outcome: 'ignored', current: current.status };
    }

    const version = current.version + 1;
    // One statement writes the change and returns the row, columns named as Prisma names them.
    // (A test compares it with a fresh read, so a column added later cannot go missing here.)
    const [payment] = await tx.$queryRaw<Payment[]>`
      UPDATE payments
      SET status = ${to}::payment_status, version = ${version}, updated_at = now(),
          provider_ref = coalesce(${changes.providerRef ?? null}::text, provider_ref),
          checkout_url = coalesce(${changes.checkoutUrl ?? null}::text, checkout_url)
      WHERE id = ${paymentId}::uuid
      RETURNING id, merchant_id AS "merchantId", amount_minor AS "amountMinor", status, provider,
        provider_ref AS "providerRef", merchant_reference AS "merchantReference",
        checkout_url AS "checkoutUrl", return_url AS "returnUrl", metadata, version,
        expires_at AS "expiresAt", created_at AS "createdAt", updated_at AS "updatedAt"`;
    if (payment === undefined) throw new Error(`Payment ${paymentId} vanished under its row lock`);
    await tx.paymentEvent.create({
      data: { paymentId, fromStatus: current.status, toStatus: to, reason, version },
    });
    // The merchant's notification commits or rolls back with the change it announces: no change
    // goes unannounced, and no announcement describes a change that never happened.
    await tx.outboxEvent.create({ data: paymentStatusEvent(payment) });
    if (to === 'succeeded') {
      // Exactly once per payment: this transition applies once, and the posting key is unique.
      await this.ledger.post(tx, paymentCapturedPosting(payment));
    }
    return { outcome: 'applied', from: current.status, to, version, payment };
  }
}
