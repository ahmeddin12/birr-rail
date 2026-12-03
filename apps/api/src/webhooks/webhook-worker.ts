import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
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
  private loop: Promise<void> | null = null;
  private stopping = new AbortController();

  constructor(
    private readonly queue: WebhookQueueService,
    private readonly processor: WebhookProcessor,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Claims one batch and processes it. Returns how many events were claimed. */
  async runOnce(batchSize = BATCH_SIZE): Promise<number> {
    const events = await this.queue.claim(batchSize);
    // In parallel: each event has its own lease, which a slow neighbour must not use up.
    await Promise.all(events.map((event) => this.handle(event)));
    return events.length;
  }

  /** Polls until stop(). Waits only when the queue was empty. */
  start(): void {
    if (this.loop !== null) return;
    this.stopping = new AbortController();
    this.loop = this.poll(this.stopping.signal);
  }

  /** Lets the batch in progress finish, then returns. Unfinished events wait for their lease. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await this.loop;
    this.loop = null;
  }

  onApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private async poll(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let claimed = 0;
      try {
        claimed = await this.runOnce();
      } catch (error) {
        this.logger.error({ error: describeError(error) }, 'Webhook worker could not claim events');
      }
      if (claimed === 0) {
        await sleep(this.env.BIRRRAIL_WORKER_POLL_MS, undefined, { signal }).catch(() => undefined);
      }
    }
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
