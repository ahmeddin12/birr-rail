import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import type { OutboxStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { backoffSeconds } from '../queue/backoff.js';
import { describeError } from '../webhooks/webhook-queue.service.js';

/** An outbox event a dispatcher has claimed. */
export interface ClaimedOutboxEvent {
  id: string;
  merchantId: string;
  type: string;
  payload: unknown;
  /** This claim's attempt number, and the fencing token for finishing it. */
  attempts: number;
  paymentId: string | null;
  /** The request or job run that caused the event, for the dispatcher's log lines. */
  requestId: string | null;
}

const RETRY = { baseSeconds: 5, maxSeconds: 3_600 };

/**
 * outbox_events used as a job queue, with the same claim, lease, fence and backoff as the
 * inbound webhook queue (webhook-queue.service.ts). Two tables with different statuses and
 * columns: the SQL is repeated rather than abstracted.
 */
@Injectable()
export class OutboxQueueService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Claims up to `limit` due events. SKIP LOCKED keeps concurrent dispatchers apart. */
  claim(limit: number): Promise<ClaimedOutboxEvent[]> {
    return this.prisma.$queryRaw<ClaimedOutboxEvent[]>`
      WITH due AS (
        SELECT id FROM outbox_events
        WHERE status = 'pending'
          AND available_at <= now()
          AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY created_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE outbox_events AS event
      SET locked_until = now() + ${this.env.BIRRRAIL_WORKER_LEASE_SECONDS}::int * interval '1 second',
          attempts = event.attempts + 1
      FROM due
      WHERE event.id = due.id
      RETURNING event.id, event.merchant_id AS "merchantId", event.type, event.payload,
                event.attempts, event.payment_id AS "paymentId", event.request_id AS "requestId"`;
  }

  /**
   * Finishes a claimed event as delivered or no_endpoint. Fenced like fail(): returns false if
   * another dispatcher has taken the event over since, in which case it will deliver it again.
   */
  async finish(
    event: ClaimedOutboxEvent,
    status: Extract<OutboxStatus, 'delivered' | 'no_endpoint'>,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET status = ${status}::outbox_status, finished_at = now(), locked_until = NULL,
          last_error = NULL
      WHERE id = ${event.id}::uuid AND status = 'pending' AND attempts = ${event.attempts}`;
    return updated === 1;
  }

  /** Records a failed attempt: back off and retry, or mark the event dead once attempts run out. */
  async fail(event: ClaimedOutboxEvent, error: unknown): Promise<'retry' | 'dead' | 'superseded'> {
    const dead = event.attempts >= this.env.BIRRRAIL_OUTBOX_MAX_ATTEMPTS;
    const delay = backoffSeconds(event.attempts, RETRY);
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET status = ${dead ? 'dead' : 'pending'}::outbox_status,
          available_at = now() + ${delay}::int * interval '1 second',
          locked_until = NULL,
          last_error = ${describeError(error)},
          finished_at = CASE WHEN ${dead}::boolean THEN now() END
      WHERE id = ${event.id}::uuid AND status = 'pending' AND attempts = ${event.attempts}`;
    if (updated === 0) {
      return 'superseded';
    }
    return dead ? 'dead' : 'retry';
  }

  /**
   * Queues a dead (or never delivered) event again with a fresh set of attempts. Scoped by
   * merchant. Returns false if the merchant has no such event in a retryable status.
   */
  async requeue(merchantId: string, eventId: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET status = 'pending', attempts = 0, available_at = now(), locked_until = NULL,
          last_error = NULL, finished_at = NULL
      WHERE id = ${eventId}::uuid AND merchant_id = ${merchantId}::uuid
        AND status IN ('dead', 'no_endpoint')`;
    return updated === 1;
  }
}
