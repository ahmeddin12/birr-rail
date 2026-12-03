import { randomUUID } from 'node:crypto';
import {
  SANDBOX_SIGNATURE_HEADER,
  type SandboxCharge,
  type SandboxChargeStatus,
  type SandboxWebhookEvent,
  signSandboxWebhook,
} from '@birr-rail/provider-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

/** The same signed bytes three times: what a provider's retries look like. */
const DUPLICATE_DELIVERIES = 3;

/**
 * The Sandbox's outbound side: what a provider sends once a customer finishes paying, shaped by
 * the charge's behaviour:
 * - succeed: one event;
 * - duplicate_webhook: that event three times, at once;
 * - out_of_order: that event, then an older event claiming the opposite status;
 * - never_confirms: nothing at all, a lost webhook. The charge is settled anyway, so only
 *   reconciliation (Phase 5) can find it.
 * One attempt per delivery and no retries: failures are logged.
 */
@Injectable()
export class SandboxWebhookSender {
  private readonly logger = new Logger(SandboxWebhookSender.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  async sendFor(charge: SandboxCharge): Promise<void> {
    const event = eventFor(charge.txRef, charge.status, new Date());
    switch (charge.behavior) {
      case 'never_confirms':
        return;
      case 'duplicate_webhook': {
        const signed = this.sign(event);
        await Promise.all(
          Array.from({ length: DUPLICATE_DELIVERIES }, () => this.post(event, signed)),
        );
        return;
      }
      case 'out_of_order': {
        await this.post(event, this.sign(event));
        const stale = eventFor(
          charge.txRef,
          charge.status === 'succeeded' ? 'failed' : 'succeeded',
          new Date(Date.now() - 60_000),
        );
        await this.post(stale, this.sign(stale));
        return;
      }
      default:
        await this.post(event, this.sign(event));
    }
  }

  private sign(event: SandboxWebhookEvent) {
    return signSandboxWebhook(event, this.env.BIRRRAIL_SANDBOX_WEBHOOK_SECRET);
  }

  private async post(
    event: SandboxWebhookEvent,
    { body, signature }: { body: string; signature: string },
  ): Promise<void> {
    const context = { eventId: event.id, type: event.type, txRef: event.data.tx_ref };
    try {
      const response = await fetch(this.env.BIRRRAIL_SANDBOX_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SANDBOX_SIGNATURE_HEADER]: signature },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel();
      if (!response.ok) {
        this.logger.warn({ ...context, status: response.status }, 'Sandbox webhook refused');
      }
    } catch (error) {
      this.logger.warn(
        { ...context, error: error instanceof Error ? error.message : String(error) },
        'Sandbox webhook not delivered',
      );
    }
  }
}

function eventFor(
  txRef: string,
  status: SandboxChargeStatus,
  createdAt: Date,
): SandboxWebhookEvent {
  return {
    id: `sbx_evt_${randomUUID()}`,
    type: status === 'failed' ? 'charge.failed' : 'charge.succeeded',
    created_at: createdAt.toISOString(),
    data: { tx_ref: txRef, status },
  };
}
