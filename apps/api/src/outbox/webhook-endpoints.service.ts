import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import type { OutboxEvent, WebhookEndpoint } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RESOLVER, type Resolver, checkDestination } from './destination-guard.js';
import { webhookTestEvent } from './outbox-event.js';
import { deriveSigningSecret } from './signing-secret.js';

export interface SavedEndpoint {
  endpoint: WebhookEndpoint;
  /** Only when a secret was just issued: on creation or rotation. Shown once. */
  secret: string | null;
}

@Injectable()
export class WebhookEndpointsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    @Inject(RESOLVER) private readonly resolve: Resolver,
  ) {}

  findForMerchant(merchantId: string): Promise<WebhookEndpoint | null> {
    return this.prisma.webhookEndpoint.findUnique({ where: { merchantId } });
  }

  /**
   * Queues a webhook.test event for the dispatcher. Null when the merchant has no endpoint to
   * test. Endpoints are never deleted, so checking first and inserting after cannot race.
   */
  async queueTestEvent(merchantId: string): Promise<OutboxEvent | null> {
    if ((await this.findForMerchant(merchantId)) === null) {
      return null;
    }
    return this.prisma.outboxEvent.create({ data: webhookTestEvent(merchantId) });
  }

  /**
   * Creates or updates the merchant's endpoint. Throws BlockedDestinationError for a URL that
   * may not be called. The insert claims the row with ON CONFLICT DO NOTHING, so two first
   * requests at once create one endpoint and issue one secret; the loser updates instead.
   */
  async save(merchantId: string, url: string, rotateSecret: boolean): Promise<SavedEndpoint> {
    // Checked here for fast feedback; the dispatcher checks again at every delivery.
    await checkDestination(url, {
      allowPrivateTargets: this.env.BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS,
      resolve: this.resolve,
    });

    const inserted = await this.prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO webhook_endpoints (merchant_id, url)
      VALUES (${merchantId}::uuid, ${url})
      ON CONFLICT (merchant_id) DO NOTHING
      RETURNING id`;
    if (inserted.length === 1) {
      const endpoint = await this.prisma.webhookEndpoint.findUniqueOrThrow({
        where: { merchantId },
      });
      return { endpoint, secret: this.secretFor(endpoint) };
    }

    const endpoint = await this.prisma.webhookEndpoint.update({
      where: { merchantId },
      data: {
        url,
        updatedAt: new Date(),
        ...(rotateSecret ? { secretVersion: { increment: 1 } } : {}),
      },
    });
    return { endpoint, secret: rotateSecret ? this.secretFor(endpoint) : null };
  }

  secretFor(endpoint: Pick<WebhookEndpoint, 'merchantId' | 'secretVersion'>): string {
    return deriveSigningSecret(
      this.env.BIRRRAIL_WEBHOOK_SIGNING_KEY,
      endpoint.merchantId,
      endpoint.secretVersion,
    );
  }
}
