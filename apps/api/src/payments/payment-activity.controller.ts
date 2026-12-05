import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError } from '../errors/api-error.js';
import type { Payment } from '../generated/prisma/client.js';
import type { PaymentStatus, WebhookEventStatus } from '../generated/prisma/enums.js';
import {
  type WebhookEventResponse,
  deliveriesIncluded,
  toWebhookEventResponse,
} from '../outbox/webhook-event.response.js';
import { CAPPED_LIST_MAX, type CappedList, toCappedList } from '../pagination/capped-list.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type RefundResponse, toRefundResponse } from '../refunds/refund.response.js';
import { PaymentsService } from './payments.service.js';

export interface PaymentStatusChangeResponse {
  object: 'payment_status_change';
  from_status: PaymentStatus;
  to_status: PaymentStatus;
  /** Why it happened, e.g. "webhook:sandbox" or "reconciliation:<run id>". */
  reason: string;
  version: number;
  created_at: string;
}

/**
 * A webhook the provider sent about this payment, and what processing it concluded. Never its
 * body: provider bodies can hold the customer's name, email and phone number.
 */
export interface ProviderWebhookResponse {
  id: string;
  object: 'provider_webhook';
  provider: string;
  event_type: string;
  status: WebhookEventStatus;
  /** e.g. "applied", "unchanged", "still_pending", "verification_mismatch". */
  outcome: string | null;
  attempts: number;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
}

const paymentIdSchema = z.uuid();

/**
 * What happened to one payment, for the Console's payment page. Each list belongs to the
 * payment and stays short, so it comes whole (up to CAPPED_LIST_MAX) without a cursor.
 */
@ApiTags('Payments')
@Controller('v1/payments/:id')
export class PaymentActivityController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Every status change, oldest first. At most four: the state machine allows no more. */
  @Get('history')
  async history(
    @CurrentMerchant() merchantId: string,
    @Param('id') id: string,
  ): Promise<CappedList<PaymentStatusChangeResponse>> {
    const payment = await this.paymentOf(merchantId, id);
    const changes = await this.prisma.paymentEvent.findMany({
      where: { paymentId: payment.id },
      orderBy: { version: 'asc' },
      take: CAPPED_LIST_MAX + 1,
    });
    return toCappedList(changes, (change) => ({
      object: 'payment_status_change',
      from_status: change.fromStatus,
      to_status: change.toStatus,
      reason: change.reason,
      version: change.version,
      created_at: change.createdAt.toISOString(),
    }));
  }

  /**
   * Webhooks the payment's provider sent naming this payment, newest first. A webhook only
   * claims the payment; processing asked the provider before acting on it (see outcome).
   */
  @Get('provider-webhooks')
  async providerWebhooks(
    @CurrentMerchant() merchantId: string,
    @Param('id') id: string,
  ): Promise<CappedList<ProviderWebhookResponse>> {
    const payment = await this.paymentOf(merchantId, id);
    const webhooks = await this.prisma.providerWebhookEvent.findMany({
      where: { provider: payment.provider, txRef: payment.id },
      // The body stays in the database: it is never selected, so it cannot leak from here.
      select: {
        id: true,
        provider: true,
        eventType: true,
        status: true,
        outcome: true,
        attempts: true,
        lastError: true,
        receivedAt: true,
        processedAt: true,
      },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: CAPPED_LIST_MAX + 1,
    });
    return toCappedList(webhooks, (webhook) => ({
      id: webhook.id,
      object: 'provider_webhook',
      provider: webhook.provider,
      event_type: webhook.eventType,
      status: webhook.status,
      outcome: webhook.outcome,
      attempts: webhook.attempts,
      last_error: webhook.lastError,
      received_at: webhook.receivedAt.toISOString(),
      processed_at: webhook.processedAt?.toISOString() ?? null,
    }));
  }

  /** The webhook events sent to the merchant about this payment, newest first. */
  @Get('webhook-events')
  async webhookEvents(
    @CurrentMerchant() merchantId: string,
    @Param('id') id: string,
  ): Promise<CappedList<WebhookEventResponse>> {
    const payment = await this.paymentOf(merchantId, id);
    const events = await this.prisma.outboxEvent.findMany({
      where: { paymentId: payment.id, merchantId },
      include: deliveriesIncluded,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CAPPED_LIST_MAX + 1,
    });
    return toCappedList(events, toWebhookEventResponse);
  }

  /** The payment's refunds, newest first. */
  @Get('refunds')
  async refunds(
    @CurrentMerchant() merchantId: string,
    @Param('id') id: string,
  ): Promise<CappedList<RefundResponse>> {
    const payment = await this.paymentOf(merchantId, id);
    const refunds = await this.prisma.refund.findMany({
      where: { paymentId: payment.id, merchantId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CAPPED_LIST_MAX + 1,
    });
    return toCappedList(refunds, toRefundResponse);
  }

  /** A malformed id, a missing payment and another merchant's payment all get the same 404. */
  private async paymentOf(merchantId: string, id: string): Promise<Payment> {
    const payment = paymentIdSchema.safeParse(id).success
      ? await this.payments.findForMerchant(merchantId, id)
      : null;
    if (payment === null) {
      throw new ApiError(404, 'not_found_error', 'payment_not_found', 'No such payment.');
    }
    return payment;
  }
}
