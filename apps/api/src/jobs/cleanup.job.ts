import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ScheduledJob } from './job-scheduler.js';

/** Rows deleted per statement, so a big backlog never holds long locks. */
const BATCH = 1_000;
/** At most this many batches per run; the rest waits for the next hour. */
const MAX_BATCHES = 100;

/**
 * Deletes what is no longer needed:
 * - Idempotency keys older than BIRRRAIL_IDEMPOTENCY_RETENTION_HOURS (24). After that, a retry
 *   with the same key is treated as a new request, the usual contract for idempotency keys.
 * - Processed provider webhooks older than BIRRRAIL_WEBHOOK_RETENTION_DAYS (30). Their raw
 *   bodies can hold customer names, emails and phone numbers. Providers stop retrying long
 *   before (Chapa: 72 hours), so deduplication is unaffected. Dead events are kept for a person.
 * - Console sessions past their expiry. They stopped working then; this only clears the rows.
 */
@Injectable()
export class CleanupJob implements ScheduledJob {
  readonly name = 'cleanup';
  readonly everySeconds = 3_600;
  readonly leaseSeconds = 1_800;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async run(): Promise<string> {
    const idempotencyKeys = await this.inBatches(
      () => this.prisma.$executeRaw`
        DELETE FROM idempotency_keys WHERE id IN (
          SELECT id FROM idempotency_keys
          WHERE created_at < now() - ${this.env.BIRRRAIL_IDEMPOTENCY_RETENTION_HOURS}::int * interval '1 hour'
          LIMIT ${BATCH})`,
    );
    const webhookEvents = await this.inBatches(
      () => this.prisma.$executeRaw`
        DELETE FROM provider_webhook_events WHERE id IN (
          SELECT id FROM provider_webhook_events
          WHERE status = 'processed'
            AND processed_at < now() - ${this.env.BIRRRAIL_WEBHOOK_RETENTION_DAYS}::int * interval '1 day'
          LIMIT ${BATCH})`,
    );
    const consoleSessions = await this.inBatches(
      () => this.prisma.$executeRaw`
        DELETE FROM console_sessions WHERE id IN (
          SELECT id FROM console_sessions WHERE expires_at < now() LIMIT ${BATCH})`,
    );
    return JSON.stringify({ idempotencyKeys, webhookEvents, consoleSessions });
  }

  private async inBatches(deleteBatch: () => Promise<number>): Promise<number> {
    let total = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const deleted = await deleteBatch();
      total += deleted;
      if (deleted < BATCH) break;
    }
    return total;
  }
}
