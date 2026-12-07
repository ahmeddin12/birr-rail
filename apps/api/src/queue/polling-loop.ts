import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '@nestjs/common';

/**
 * Calls `runOnce` again and again until stopped, waiting `pollMs` only after a run found no
 * work. A failed run is logged and the loop goes on: one bad iteration must not stop a worker.
 */
export class PollingLoop {
  private loop: Promise<void> | null = null;
  private stopping = new AbortController();

  constructor(
    private readonly runOnce: () => Promise<number>,
    private readonly pollMs: number,
    private readonly logger: Logger,
    /** Hears about every failed run, e.g. to report it. */
    private readonly onError: (error: unknown) => void = () => undefined,
  ) {}

  start(): void {
    if (this.loop !== null) return;
    this.stopping = new AbortController();
    this.loop = this.poll(this.stopping.signal);
  }

  /** Lets the run in progress finish, then returns. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await this.loop;
    this.loop = null;
  }

  private async poll(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let found = 0;
      try {
        found = await this.runOnce();
      } catch (error) {
        this.logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          'Polling run failed',
        );
        this.onError(error);
      }
      if (found === 0) {
        await sleep(this.pollMs, undefined, { signal }).catch(() => undefined);
      }
    }
  }
}
