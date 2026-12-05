import { randomUUID } from 'node:crypto';
import type { CreateRefundParams as RefundBody, Refund } from '@birr-rail/shared/api-types';
import { type CreateOptions, pathSegment } from './payments.js';
import type { Transport } from './transport.js';

export interface CreateRefundParams extends RefundBody {
  /** The succeeded payment to refund. */
  payment_id: string;
}

export class Refunds {
  constructor(private readonly transport: Transport) {}

  /**
   * Refunds all or part of a succeeded payment. The refund starts pending; refund.succeeded or
   * refund.failed follows as a webhook.
   */
  create(params: CreateRefundParams, options: CreateOptions = {}): Promise<Refund> {
    const { payment_id: paymentId, ...body } = params;
    return this.transport.request({
      method: 'POST',
      path: `/v1/payments/${pathSegment(paymentId)}/refunds`,
      body,
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
    });
  }
}
