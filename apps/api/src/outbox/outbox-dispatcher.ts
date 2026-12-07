import { signTimestamped } from '@birr-rail/provider-kit';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { ERROR_REPORTER, type ErrorReporter } from '../errors/error-reporter.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PollingLoop } from '../queue/polling-loop.js';
import { runWithWorkContext } from '../logging/work-context.js';
import { describeError } from '../webhooks/webhook-queue.service.js';
import { RESOLVER, type Resolver } from './destination-guard.js';
import { type ClaimedOutboxEvent, OutboxQueueService } from './outbox-queue.service.js';
import { postWebhook } from './outbound-http.js';
import type { WebhookEventBody } from './outbox-event.js';
import { WebhookEndpointsService } from './webhook-endpoints.service.js';

const BATCH_SIZE = 10;

export const SIGNATURE_HEADER = 'Birr-Rail-Signature';
export const EVENT_ID_HEADER = 'Birr-Rail-Event-Id';

/**
 * Delivers outbox events to merchants' endpoints. At least once: an event whose delivery may
 * have reached the merchant before the dispatcher died is delivered again, with the same event
 * id, so merchants must dedupe on it. Runs in the worker process next to the webhook worker.
 */
@Injectable()
export class OutboxDispatcher implements OnApplicationShutdown {
  private readonly logger = new Logger(OutboxDispatcher.name);
  private readonly loop: PollingLoop;

  constructor(
    private readonly queue: OutboxQueueService,
    private readonly endpoints: WebhookEndpointsService,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    @Inject(RESOLVER) private readonly resolve: Resolver,
    @Inject(ERROR_REPORTER) reporter: ErrorReporter,
  ) {
    this.loop = new PollingLoop(
      () => this.runOnce(),
      env.BIRRRAIL_WORKER_POLL_MS,
      this.logger,
      (error) => {
        reporter.report(error);
      },
    );
  }

  /** Claims one batch and delivers it. Returns how many events were claimed. */
  async runOnce(batchSize = BATCH_SIZE): Promise<number> {
    const events = await this.queue.claim(batchSize);
    // Each in the context of the request or job run that caused it.
    await Promise.all(
      events.map((event) =>
        runWithWorkContext(
          { requestId: event.requestId ?? undefined, paymentId: event.paymentId ?? undefined },
          () => this.handle(event),
        ),
      ),
    );
    return events.length;
  }

  start(): void {
    this.loop.start();
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  onApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private async handle(event: ClaimedOutboxEvent): Promise<void> {
    const context = { outboxEventId: event.id, type: event.type, attempt: event.attempts };
    try {
      const outcome = await this.deliver(event);
      this.logger.log({ ...context, outcome }, 'Outbox event handled');
    } catch (error) {
      try {
        const result = await this.queue.fail(event, error);
        const details = { ...context, result, error: describeError(error) };
        if (result === 'dead') {
          this.logger.error(details, 'Outbox event dead after its last attempt');
        } else {
          this.logger.warn(details, 'Outbox delivery failed');
        }
      } catch (failError) {
        // The lease runs out and the event is delivered again.
        this.logger.error(
          { ...context, error: describeError(failError) },
          'Could not record a failed delivery',
        );
      }
    }
  }

  /** Throws on a failed delivery, so handle() schedules the retry. */
  private async deliver(event: ClaimedOutboxEvent): Promise<string> {
    // Read at delivery time: a merchant who changes the URL gets later retries at the new one.
    const endpoint = await this.prisma.webhookEndpoint.findUnique({
      where: { merchantId: event.merchantId },
    });
    if (endpoint === null) {
      await this.queue.finish(event, 'no_endpoint');
      return 'no_endpoint';
    }

    const body = JSON.stringify(event.payload);
    const eventId = (event.payload as WebhookEventBody).id;
    const result = await postWebhook(
      endpoint.url,
      body,
      {
        'Content-Type': 'application/json',
        'User-Agent': 'BirrRail-Webhooks/1.0',
        [EVENT_ID_HEADER]: eventId,
        // Timestamp and body signed together, so a captured delivery cannot be replayed later.
        [SIGNATURE_HEADER]: signTimestamped(
          this.endpoints.secretFor(endpoint),
          body,
          Math.floor(Date.now() / 1000),
        ),
      },
      {
        allowPrivateTargets: this.env.BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS,
        resolve: this.resolve,
      },
    );

    await this.prisma.webhookDelivery.create({
      data: {
        outboxEventId: event.id,
        attempt: event.attempts,
        url: endpoint.url,
        statusCode: result.statusCode,
        error: result.error,
        durationMs: result.durationMs,
      },
    });

    if (result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300) {
      await this.queue.finish(event, 'delivered');
      return 'delivered';
    }
    throw new Error(result.error ?? `endpoint answered HTTP ${String(result.statusCode)}`);
  }
}
