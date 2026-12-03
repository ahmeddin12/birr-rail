import { type CreateRefundRequest, createRefundRequestSchema } from '@birr-rail/shared';
import { Body, Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError, toErrorBody } from '../errors/api-error.js';
import { parseIdempotencyKey } from '../idempotency/idempotency-key.js';
import { IdempotencyService, type StoredResponse } from '../idempotency/idempotency.service.js';
import { requestIdOf } from '../logging/request-id.js';
import { PaymentsService } from '../payments/payments.service.js';
import { ZodValidationPipe } from '../validation/zod-validation.pipe.js';
import { toRefundResponse } from './refund.response.js';
import { type CreateRefundOutcome, RefundsService } from './refunds.service.js';

const paymentIdSchema = z.uuid();

@Controller('v1/payments')
export class RefundsController {
  constructor(
    private readonly refunds: RefundsService,
    private readonly payments: PaymentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * The body and the payment's existence are checked before the Idempotency-Key is claimed, so
   * those mistakes do not use up the key. Refusals that depend on the payment's state (already
   * refunded, too much) are stored and replayed like any other response.
   */
  @Post(':id/refunds')
  async create(
    @CurrentMerchant() merchantId: string,
    @Param('id') paymentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodValidationPipe(createRefundRequestSchema)) body: CreateRefundRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<unknown> {
    const exists =
      paymentIdSchema.safeParse(paymentId).success &&
      (await this.payments.findForMerchant(merchantId, paymentId)) !== null;
    if (!exists) {
      throw new ApiError(404, 'not_found_error', 'payment_not_found', 'No such payment.');
    }

    const requestId = requestIdOf(request);
    const result = await this.idempotency.execute(
      {
        merchantId,
        key: parseIdempotencyKey(idempotencyKey),
        method: 'POST',
        path: `/v1/payments/${paymentId}/refunds`,
        body,
        requestId,
      },
      async () => toHttpResponse(await this.refunds.create(merchantId, paymentId, body), requestId),
    );
    response.status(result.status);
    if (result.replayed) {
      response.setHeader('Idempotent-Replayed', 'true');
    }
    return result.body;
  }
}

function toHttpResponse(outcome: CreateRefundOutcome, requestId: string): StoredResponse {
  if (outcome.kind === 'created') {
    return { status: 201, body: toRefundResponse(outcome.refund) };
  }
  return { status: outcome.error.status, body: toErrorBody(outcome.error, requestId) };
}
