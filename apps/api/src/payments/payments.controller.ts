import {
  type CreatePaymentRequest,
  createPaymentRequestSchema,
  paymentPageSchema,
  paymentSchema,
} from '@birr-rail/shared';
import { Controller, Get, Headers, Param, Post, Req, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError, toErrorBody } from '../errors/api-error.js';
import { PaymentStatus } from '../generated/prisma/enums.js';
import { parseIdempotencyKey } from '../idempotency/idempotency-key.js';
import { IdempotencyService, type StoredResponse } from '../idempotency/idempotency.service.js';
import { requestIdOf } from '../logging/request-id.js';
import { type Page, decodeCursor, pageQuerySchema, toPage } from '../pagination/cursor.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { ApiIdempotencyKey } from '../openapi/decorators.js';
import { ValidBody, ValidQuery } from '../validation/valid-params.js';
import { type PaymentResponse, toPaymentResponse } from './payment.response.js';
import { type CreatePaymentOutcome, PaymentsService } from './payments.service.js';

const paymentIdSchema = z.uuid();

const listPaymentsQuerySchema = pageQuerySchema
  .extend({
    status: z.enum(PaymentStatus).optional(),
    /** Inclusive. An ISO 8601 time with a zone, e.g. 2026-12-04T00:00:00+03:00. */
    created_from: z.iso.datetime({ offset: true }).optional(),
    /** Exclusive. */
    created_to: z.iso.datetime({ offset: true }).optional(),
    merchant_reference: z.string().min(1).max(255).optional(),
  })
  .refine(
    (query) =>
      query.created_from === undefined ||
      query.created_to === undefined ||
      new Date(query.created_from) < new Date(query.created_to),
    { path: ['created_to'], message: 'must be later than created_from' },
  );

type ListPaymentsQuery = z.output<typeof listPaymentsQuerySchema>;

@ApiTags('Payments')
@Controller('v1/payments')
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly idempotency: IdempotencyService,
    private readonly providers: PaymentProviders,
  ) {}

  /**
   * The body and provider are checked before the Idempotency-Key is claimed, so a rejected request
   * does not use up the key: the merchant can fix it and retry with the same key.
   */
  @ApiOperation({
    summary: 'Create a payment',
    description:
      'Starts a payment with the provider. Once it is pending, send the customer to checkout_url. The outcome arrives as a webhook.',
  })
  @ApiIdempotencyKey()
  @ApiCreatedResponse({ description: 'The payment.', standardSchema: paymentSchema })
  @Post()
  async create(
    @CurrentMerchant() merchantId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @ValidBody(createPaymentRequestSchema) body: CreatePaymentRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<unknown> {
    if (this.providers.find(body.provider) === undefined) {
      throw new ApiError(
        400,
        'invalid_request_error',
        'provider_not_enabled',
        `Provider "${body.provider}" is not enabled on this deployment.`,
      );
    }
    const requestId = requestIdOf(request);
    const result = await this.idempotency.execute(
      {
        merchantId,
        key: parseIdempotencyKey(idempotencyKey),
        method: 'POST',
        path: '/v1/payments',
        body,
        requestId,
      },
      async () => toHttpResponse(await this.payments.create(merchantId, body), requestId),
    );
    response.status(result.status);
    if (result.replayed) {
      response.setHeader('Idempotent-Replayed', 'true');
    }
    return result.body;
  }

  @ApiOperation({
    summary: 'List payments',
    description: 'Newest first, one cursor page at a time.',
  })
  @ApiOkResponse({ description: 'One page of payments.', standardSchema: paymentPageSchema })
  @Get()
  async list(
    @CurrentMerchant() merchantId: string,
    @ValidQuery(listPaymentsQuerySchema) query: ListPaymentsQuery,
  ): Promise<Page<PaymentResponse>> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const payments = await this.payments.list(
      merchantId,
      {
        status: query.status,
        createdFrom: query.created_from === undefined ? undefined : new Date(query.created_from),
        createdTo: query.created_to === undefined ? undefined : new Date(query.created_to),
        merchantReference: query.merchant_reference,
      },
      cursor,
      query.limit + 1,
    );
    return toPage(
      payments,
      query.limit,
      (payment) => ({ at: payment.createdAt, id: payment.id }),
      toPaymentResponse,
    );
  }

  @ApiOperation({
    summary: 'Retrieve a payment',
    description: 'The payment as it is now. Act on this rather than on an older webhook copy.',
  })
  @ApiOkResponse({ description: 'The payment.', standardSchema: paymentSchema })
  @Get(':id')
  async get(
    @CurrentMerchant() merchantId: string,
    @Param('id') id: string,
  ): Promise<PaymentResponse> {
    // A malformed id, a missing payment and another merchant's payment all get the same 404.
    const payment = paymentIdSchema.safeParse(id).success
      ? await this.payments.findForMerchant(merchantId, id)
      : null;
    if (payment === null) {
      throw new ApiError(404, 'not_found_error', 'payment_not_found', 'No such payment.');
    }
    return toPaymentResponse(payment);
  }
}

function toHttpResponse(outcome: CreatePaymentOutcome, requestId: string): StoredResponse {
  if (outcome.kind === 'processed') {
    return { status: 201, body: toPaymentResponse(outcome.payment) };
  }
  return {
    status: 502,
    body: toErrorBody(
      new ApiError(
        502,
        'api_error',
        'provider_unavailable',
        'The payment provider did not answer. The payment was recorded and will be resolved automatically; check its status before creating another for the same order.',
        { payment_id: outcome.paymentId },
      ),
      requestId,
    ),
  };
}
