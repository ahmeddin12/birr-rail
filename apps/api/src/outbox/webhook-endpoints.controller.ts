import { type WebhookEndpointRequest, webhookEndpointRequestSchema } from '@birr-rail/shared';
import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { ApiError } from '../errors/api-error.js';
import type { WebhookEndpoint } from '../generated/prisma/client.js';
import { ZodValidationPipe } from '../validation/zod-validation.pipe.js';
import { BlockedDestinationError } from './destination-guard.js';
import { type WebhookEventResponse, toWebhookEventResponse } from './webhook-event.response.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

export interface WebhookEndpointResponse {
  object: 'webhook_endpoint';
  url: string;
  secret_version: number;
  /** Present only in the response that issued it. Store it then: it is not shown again. */
  secret?: string;
  created_at: string;
  updated_at: string;
}

@Controller('v1/merchant/webhook-endpoint')
export class WebhookEndpointsController {
  constructor(private readonly endpoints: WebhookEndpointsService) {}

  @Put()
  async save(
    @CurrentMerchant() merchantId: string,
    @Body(new ZodValidationPipe(webhookEndpointRequestSchema)) body: WebhookEndpointRequest,
  ): Promise<WebhookEndpointResponse> {
    try {
      const { endpoint, secret } = await this.endpoints.save(
        merchantId,
        body.url,
        body.rotate_secret,
      );
      return { ...toResponse(endpoint), ...(secret === null ? {} : { secret }) };
    } catch (error) {
      if (error instanceof BlockedDestinationError) {
        throw new ApiError(
          400,
          'invalid_request_error',
          'webhook_url_rejected',
          'Birr Rail will not send webhooks to this URL.',
          { reason: error.problem },
        );
      }
      throw error;
    }
  }

  @Get()
  async get(@CurrentMerchant() merchantId: string): Promise<WebhookEndpointResponse> {
    const endpoint = await this.endpoints.findForMerchant(merchantId);
    if (endpoint === null) {
      throw noEndpoint();
    }
    return toResponse(endpoint);
  }

  /**
   * Queues a webhook.test event, signed and delivered like any other, so the merchant can see
   * their endpoint working before real payments depend on it. Follow it at GET
   * /v1/outbox/events/:id.
   */
  @Post('test')
  @HttpCode(202)
  async sendTest(@CurrentMerchant() merchantId: string): Promise<WebhookEventResponse> {
    const event = await this.endpoints.queueTestEvent(merchantId);
    if (event === null) {
      throw noEndpoint();
    }
    return toWebhookEventResponse({ ...event, deliveries: [] });
  }
}

function noEndpoint(): ApiError {
  return new ApiError(
    404,
    'not_found_error',
    'webhook_endpoint_not_found',
    'No webhook endpoint is set.',
  );
}

function toResponse(endpoint: WebhookEndpoint): WebhookEndpointResponse {
  return {
    object: 'webhook_endpoint',
    url: endpoint.url,
    secret_version: endpoint.secretVersion,
    created_at: endpoint.createdAt.toISOString(),
    updated_at: endpoint.updatedAt.toISOString(),
  };
}
