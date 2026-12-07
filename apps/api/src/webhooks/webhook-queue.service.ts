import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { backoffSeconds } from '../queue/backoff.js';

/** A webhook event a worker has claimed. */
export interface ClaimedEvent {
  id: string;
  provider: string;
  providerEventId: string;
  eventType: string;
  txRef: string | null;
  /**
   * This claim's attempt number. It also works as a fencing token: every claim increments it,
   * so a worker whose lease ran out can tell that another worker has taken over.
   */
  attempts: number;
  /** The request that delivered the webhook, for the worker's log lines. */
  requestId: string | null;
}

export type FailResult = 'retry' | 'dead' | 'superseded';

const RETRY = { baseSeconds: 5, maxSeconds: 3_600 };

/** provider_webhook_events used as a job queue. Storing an event is what queues it. */
@Injectable()
export class WebhookQueueService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Claims up to `limit` events that are due and not held by a live lease. FOR UPDATE SKIP LOCKED
   * makes concurrent workers pass over each other's rows instead of waiting for them or taking
   * the same one. The lease makes a row claimable again if its worker dies. Every claim counts
   * as an attempt, so an event that crashes each worker that touches it still ends up dead.
   */
  claim(limit: number): Promise<ClaimedEvent[]> {
    return this.prisma.$queryRaw<ClaimedEvent[]>`
      WITH due AS (
        SELECT id FROM provider_webhook_events
        WHERE status = 'received'
          AND available_at <= now()
          AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY received_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE provider_webhook_events AS event
      SET locked_until = now() + ${this.env.BIRRRAIL_WORKER_LEASE_SECONDS}::int * interval '1 second',
          attempts = event.attempts + 1
      FROM due
      WHERE event.id = due.id
      RETURNING event.id, event.provider, event.provider_event_id AS "providerEventId",
                event.event_type AS "eventType", event.tx_ref AS "txRef", event.attempts,
                event.request_id AS "requestId"`;
  }

  /**
   * Records a failed attempt: back off and retry, or mark the event dead once attempts run out.
   * Only the latest claimant may do this. A worker that was overtaken after its lease ran out
   * changes nothing (superseded), so it cannot cancel the lease of the worker now holding it.
   */
  async fail(event: ClaimedEvent, error: unknown): Promise<FailResult> {
    const dead = event.attempts >= this.env.BIRRRAIL_WEBHOOK_MAX_ATTEMPTS;
    const delay = backoffSeconds(event.attempts, RETRY);
    const updated = await this.prisma.$executeRaw`
      UPDATE provider_webhook_events
      SET status = ${dead ? 'dead' : 'received'}::webhook_event_status,
          available_at = now() + ${delay}::int * interval '1 second',
          locked_until = NULL,
          last_error = ${describeError(error)},
          processed_at = CASE WHEN ${dead}::boolean THEN now() END
      WHERE id = ${event.id}::uuid AND status = 'received' AND attempts = ${event.attempts}`;
    if (updated === 0) {
      return 'superseded';
    }
    return dead ? 'dead' : 'retry';
  }
}

export function describeError(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.slice(0, 500);
}
