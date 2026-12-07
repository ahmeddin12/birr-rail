import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { ERROR_REPORTER, type ErrorReporter } from '../errors/error-reporter.js';
import { runWithWorkContext } from '../logging/work-context.js';
import { PollingLoop } from '../queue/polling-loop.js';
import { WebhookProcessor } from './webhook-processor.service.js';
import { type ClaimedEvent, WebhookQueueService, describeError } from './webhook-queue.service.js';

const BATCH_SIZE = 10;

/**
 * Drains the webhook queue. Runs in its own process (src/worker.ts); the API only registers it,
 * it never starts it. Any number of workers may run at once: SKIP LOCKED keeps them apart.
 */
@Injectable()
export class WebhookWorker implements OnApplicationShutdown {
  private readonly logger = new Logger(WebhookWorker.name);
  private readonly loop: PollingLoop;

  constructor(
    private readonly queue: WebhookQueueService,
    private readonly processor: WebhookProcessor,
    @Inject(ENV) env: Env,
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

  /** Claims one batch and processes it. Returns how many events were claimed. */
  async runOnce(batchSize = BATCH_SIZE): Promise<number> {
    const events = await this.queue.claim(batchSize);
    // In parallel: each event has its own lease, which a slow neighbour must not use up.
    // Each in the context of the request that delivered it, so its log lines carry that id.
    await Promise.all(
      events.map((event) =>
        runWithWorkContext({ requestId: event.requestId ?? undefined }, () => this.handle(event)),
      ),
    );
    return events.length;
  }

  /** Polls until stop(). Waits only when the queue was empty. */
  start(): void {
    this.loop.start();
  }

  /** Lets the batch in progress finish, then returns. Unfinished events wait for their lease. */
  stop(): Promise<void> {
    return this.loop.stop();
  }

  onApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private async handle(event: ClaimedEvent): Promise<void> {
    const context = { eventId: event.id, provider: event.provider, attempt: event.attempts };
    try {
      const outcome = await this.processor.process(event);
      this.logger.log({ ...context, outcome }, 'Webhook event processed');
    } catch (error) {
      try {
        const result = await this.queue.fail(event, error);
        const details = { ...context, result, error: describeError(error) };
        if (result === 'dead') {
          this.logger.error(details, 'Webhook event dead after its last attempt');
        } else {
          this.logger.warn(details, 'Webhook event failed');
        }
      } catch (failError) {
        // Not even the failure could be recorded. The lease runs out and the event is retried.
        this.logger.error(
          { ...context, error: describeError(failError) },
          'Could not record a failed webhook attempt',
        );
      }
    }
  }
}
