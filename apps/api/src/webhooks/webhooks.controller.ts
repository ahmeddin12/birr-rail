import { InvalidWebhookError, type ParsedWebhook } from '@birr-rail/provider-kit';
import {
  Controller,
  HttpCode,
  Logger,
  Param,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator.js';
import { ApiError } from '../errors/api-error.js';
import { PaymentProviders } from '../providers/payment-providers.js';
import { WebhookEventsService } from './webhook-events.service.js';

export interface WebhookAck {
  received: true;
  duplicate: boolean;
}

/** Called by providers, not merchants: protected by each provider's signature, not an API key. */
// Where providers send their webhooks: not part of the merchant API.
@ApiExcludeController()
@Public()
@Controller('v1/webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly providers: PaymentProviders,
    private readonly events: WebhookEventsService,
  ) {}

  /**
   * Verifies, stores and answers 200 at once, duplicates included: a provider retries anything
   * else for days. Nothing here calls the provider or changes a payment; the worker does both.
   */
  @Post(':provider')
  @HttpCode(200)
  async receive(
    @Param('provider') name: string,
    @Req() request: RawBodyRequest<Request>,
  ): Promise<WebhookAck> {
    const provider = this.providers.find(name);
    if (provider === undefined) {
      throw new ApiError(
        404,
        'not_found_error',
        'webhook_endpoint_not_found',
        'No webhook endpoint for this provider.',
      );
    }
    // Captured by the JSON body parser because rawBody is enabled (app.setup.ts). Other content
    // types are not parsed, so there are no bytes to check a signature against.
    const { rawBody } = request;
    if (rawBody === undefined) {
      throw new ApiError(
        400,
        'invalid_request_error',
        'webhook_body_unreadable',
        'Webhooks must be sent with Content-Type: application/json.',
      );
    }

    let event: ParsedWebhook;
    try {
      event = provider.parseWebhook({ headers: request.headers, rawBody });
    } catch (error) {
      if (!(error instanceof InvalidWebhookError)) {
        throw error;
      }
      // Never the body: it can carry customer details.
      this.logger.warn({ provider: provider.name, reason: error.reason }, 'Rejected webhook');
      throw error.reason === 'signature'
        ? new ApiError(
            401,
            'authentication_error',
            'webhook_signature_invalid',
            'Webhook signature is missing, expired or invalid.',
          )
        : new ApiError(
            400,
            'invalid_request_error',
            'webhook_payload_invalid',
            'Webhook body is not a valid event.',
          );
    }

    const { stored } = await this.events.record(provider.name, event, rawBody);
    this.logger.log(
      {
        provider: provider.name,
        eventId: event.eventId,
        eventType: event.eventType,
        duplicate: !stored,
      },
      'Webhook received',
    );
    return { received: true, duplicate: !stored };
  }
}
