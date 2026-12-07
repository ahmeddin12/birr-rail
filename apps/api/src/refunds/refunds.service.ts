import { type RefundResult, ProviderUnavailableError } from '@birr-rail/provider-kit';
import type { CreateRefundRequest } from '@birr-rail/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../errors/api-error.js';
import type { Prisma, Refund } from '../generated/prisma/client.js';
import type { PaymentStatus } from '../generated/prisma/enums.js';
import { LedgerService, refundSucceededPosting } from '../ledger/ledger.service.js';
import { refundStatusEvent } from '../outbox/outbox-event.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { setWorkPayment } from '../logging/work-context.js';

export type CreateRefundOutcome =
  /** Recorded: succeeded, failed (refused by the provider) or pending (answer not final yet). */
  | { kind: 'created'; refund: Refund }
  /** Not created: the payment cannot be refunded, or not by that much. Safe to replay. */
  | { kind: 'refused'; error: ApiError };

export type SettleOutcome = 'applied' | 'unchanged';

interface LockedPayment {
  id: string;
  status: PaymentStatus;
  amount_minor: bigint;
  provider: string;
}

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviders,
    private readonly payments: PaymentsService,
    private readonly ledger: LedgerService,
  ) {}

  /**
   * Creates a refund in three steps, like a payment, never holding a transaction while the
   * provider works:
   * 1. under the payment's row lock, check what is left and insert the refund as pending. The
   *    lock makes concurrent refunds take turns, so together they cannot exceed the payment;
   * 2. ask the provider, with our refund id as its reference;
   * 3. record a final answer through settle(). An unknown answer leaves it pending, for the
   *    refund job to resolve by asking the provider again.
   */
  async create(
    merchantId: string,
    paymentId: string,
    request: CreateRefundRequest,
  ): Promise<CreateRefundOutcome> {
    setWorkPayment(paymentId);
    const reserved = await this.prisma.$transaction(async (tx) => {
      const payment = await lockPayment(tx, paymentId, merchantId);
      if (payment === null) {
        return new ApiError(404, 'not_found_error', 'payment_not_found', 'No such payment.');
      }
      if (payment.status !== 'succeeded') {
        return new ApiError(
          409,
          'invalid_request_error',
          'payment_not_refundable',
          `Only a succeeded payment can be refunded; this one is ${payment.status}.`,
        );
      }
      const remaining = payment.amount_minor - (await reservedTotal(tx, paymentId));
      const amount = request.amount_minor === undefined ? remaining : BigInt(request.amount_minor);
      if (remaining <= 0n || amount > remaining) {
        return new ApiError(
          400,
          'invalid_request_error',
          'refund_exceeds_remaining',
          'The refund is larger than what is left to refund on this payment.',
          { remaining_minor: Number(remaining) },
        );
      }
      const refund = await tx.refund.create({
        data: { paymentId, merchantId, amountMinor: amount, reason: request.reason ?? null },
      });
      return { refund, provider: payment.provider };
    });
    if (reserved instanceof ApiError) {
      return { kind: 'refused', error: reserved };
    }

    const { refund, provider } = reserved;
    let result: RefundResult;
    try {
      result = await this.providers.get(provider).refund({
        refundId: refund.id,
        txRef: paymentId,
        amountMinor: Number(refund.amountMinor),
        reason: refund.reason,
      });
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) {
        throw error;
      }
      // Money may or may not be on its way back. Pending, never failed, until the provider says.
      this.logger.warn(
        { refundId: refund.id, provider, reason: error.message },
        'Refund outcome unknown; left pending',
      );
      return { kind: 'created', refund };
    }

    if (result.kind === 'succeeded') {
      await this.settle(refund.id, 'succeeded');
    } else if (result.kind === 'rejected') {
      await this.settle(refund.id, 'failed', result.code);
    }
    return {
      kind: 'created',
      refund: await this.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } }),
    };
  }

  /**
   * The only way a refund's status changes, once, from pending. Locks the payment and then the
   * refund, the same order as create(), so the two never deadlock and two refunds settling at
   * once cannot both miss that together they emptied the payment. A success writes the
   * reversing ledger posting, the merchant's event and, when nothing is left, moves the payment
   * to refunded, all in one transaction.
   */
  settle(
    refundId: string,
    to: 'succeeded' | 'failed',
    failureCode: string | null = null,
  ): Promise<SettleOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const { paymentId } = await tx.refund.findUniqueOrThrow({
        where: { id: refundId },
        select: { paymentId: true },
      });
      const payment = await lockPayment(tx, paymentId);
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
      if (payment === null || locked?.status !== 'pending') {
        return 'unchanged';
      }

      const refund = await tx.refund.update({
        where: { id: refundId },
        data: { status: to, failureCode, updatedAt: new Date() },
      });
      await tx.outboxEvent.create({ data: refundStatusEvent(refund) });
      if (to === 'succeeded') {
        await this.ledger.post(
          tx,
          refundSucceededPosting({ ...refund, provider: payment.provider }),
        );
        if ((await refundedTotal(tx, paymentId)) === payment.amount_minor) {
          await this.payments.transitionWithin(tx, paymentId, 'refunded', `refund:${refundId}`);
        }
      }
      return 'applied';
    });
  }
}

/** Locks the payment row; scoped to the merchant when one is given. */
async function lockPayment(
  tx: Prisma.TransactionClient,
  paymentId: string,
  merchantId?: string,
): Promise<LockedPayment | null> {
  const [payment] =
    merchantId === undefined
      ? await tx.$queryRaw<LockedPayment[]>`
          SELECT id, status, amount_minor, provider FROM payments
          WHERE id = ${paymentId}::uuid FOR UPDATE`
      : await tx.$queryRaw<LockedPayment[]>`
          SELECT id, status, amount_minor, provider FROM payments
          WHERE id = ${paymentId}::uuid AND merchant_id = ${merchantId}::uuid FOR UPDATE`;
  return payment ?? null;
}

/** Pending refunds count too: their money may already be on its way back. */
async function reservedTotal(tx: Prisma.TransactionClient, paymentId: string): Promise<bigint> {
  const { _sum } = await tx.refund.aggregate({
    where: { paymentId, status: { in: ['pending', 'succeeded'] } },
    _sum: { amountMinor: true },
  });
  return _sum.amountMinor ?? 0n;
}

async function refundedTotal(tx: Prisma.TransactionClient, paymentId: string): Promise<bigint> {
  const { _sum } = await tx.refund.aggregate({
    where: { paymentId, status: 'succeeded' },
    _sum: { amountMinor: true },
  });
  return _sum.amountMinor ?? 0n;
}
