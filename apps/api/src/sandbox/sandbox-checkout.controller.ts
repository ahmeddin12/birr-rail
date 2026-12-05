import { Controller, Get, Header, Param, Post, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator.js';
import { checkoutPage, notFoundPage } from './checkout-page.js';
import { SandboxChargesStore } from './sandbox-charges.store.js';
import { SandboxWebhookSender } from './sandbox-webhook-sender.js';

/** No scripts, no framing, forms may post only to this origin. */
const PAGE_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/**
 * The page a customer sees at a sandbox payment's checkout_url: the provider's side, played by
 * Birr Rail Sandbox. Public like any provider's checkout; the reference is an unguessable UUID.
 * It reads and writes only the Sandbox's own records, never Birr Rail's payments.
 */
// Pages for the customer, standing in for a provider's checkout: not part of the merchant API.
@ApiExcludeController()
@Public()
@Controller('sandbox/checkout')
export class SandboxCheckoutController {
  constructor(
    private readonly charges: SandboxChargesStore,
    private readonly webhooks: SandboxWebhookSender,
  ) {}

  @Get(':txRef')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', PAGE_POLICY)
  @Header('Cache-Control', 'no-store')
  async page(
    @Param('txRef') txRef: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const charge = await this.charges.find(txRef);
    if (charge === null) {
      response.status(404);
      return notFoundPage();
    }
    return checkoutPage(charge);
  }

  @Post(':txRef/pay')
  pay(@Param('txRef') txRef: string, @Res() response: Response): Promise<void> {
    return this.finish(txRef, 'succeeded', response);
  }

  @Post(':txRef/decline')
  decline(@Param('txRef') txRef: string, @Res() response: Response): Promise<void> {
    return this.finish(txRef, 'failed', response);
  }

  /**
   * Settles the charge, sends its webhooks, then sends the browser back to the page (POST, then
   * redirect, then GET), so reloading the result page cannot pay twice.
   */
  private async finish(
    txRef: string,
    status: 'succeeded' | 'failed',
    response: Response,
  ): Promise<void> {
    const charge = await this.charges.settle(txRef, status);
    if (charge !== null) {
      await this.webhooks.sendFor(charge);
    }
    // Relative to /sandbox/checkout/<txRef>/pay: back to /sandbox/checkout/<txRef>.
    response.redirect(303, `../${encodeURIComponent(txRef)}`);
  }
}
