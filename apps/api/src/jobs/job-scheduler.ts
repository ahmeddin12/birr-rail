import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { ERROR_REPORTER, type ErrorReporter } from '../errors/error-reporter.js';
import { runWithWorkContext } from '../logging/work-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PollingLoop } from '../queue/polling-loop.js';
import { describeError } from '../webhooks/webhook-queue.service.js';

export interface ScheduledJob {
  readonly name: string;
  /** How often it runs, across all workers together. */
  readonly everySeconds: number;
  /** The longest a run may take; after that another worker assumes it died and runs it. */
  readonly leaseSeconds: number;
  /** Does one run. Returns a short summary for the logs and job_leases.last_result. */
  run(): Promise<string>;
}

export const SCHEDULED_JOBS = Symbol('SCHEDULED_JOBS');

/** Runs each due job in exactly one worker at a time, using job_leases as lock and schedule. */
@Injectable()
export class JobScheduler implements OnApplicationShutdown {
  private readonly logger = new Logger(JobScheduler.name);
  private readonly loop: PollingLoop;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SCHEDULED_JOBS) private readonly jobs: ScheduledJob[],
    @Inject(ENV) env: Env,
    @Inject(ERROR_REPORTER) private readonly reporter: ErrorReporter,
  ) {
    this.loop = new PollingLoop(
      () => this.runDue(),
      env.BIRRRAIL_WORKER_POLL_MS,
      this.logger,
      (error) => {
        reporter.report(error);
      },
    );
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

  /** Runs every job that is due and not held by another worker. Returns how many ran. */
  async runDue(): Promise<number> {
    let ran = 0;
    for (const job of this.jobs) {
      if (await this.tryAcquire(job.name, job.leaseSeconds)) {
        ran += 1;
        // A run is one piece of work: its log lines, and the events it writes, share an id.
        await runWithWorkContext({ requestId: `job_${job.name}_${randomUUID()}` }, () =>
          this.runHeld(job),
        );
      }
    }
    return ran;
  }

  /**
   * Claims the job if its lease has passed. One statement decides among concurrent workers:
   * the conditional DO UPDATE only applies, and only returns a row, for the first of them.
   */
  async tryAcquire(name: string, leaseSeconds: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ name: string }[]>`
      INSERT INTO job_leases (name, locked_until, last_started_at)
      VALUES (${name}, now() + ${leaseSeconds}::int * interval '1 second', now())
      ON CONFLICT (name) DO UPDATE
        SET locked_until = EXCLUDED.locked_until, last_started_at = now()
        WHERE job_leases.locked_until <= now()
      RETURNING name`;
    return rows.length === 1;
  }

  private async runHeld(job: ScheduledJob): Promise<void> {
    let result: string;
    try {
      result = await job.run();
      this.logger.log({ job: job.name, result }, 'Scheduled job finished');
    } catch (error) {
      result = `failed: ${describeError(error)}`;
      this.logger.error({ job: job.name, error: describeError(error) }, 'Scheduled job failed');
      this.reporter.report(error);
    }
    // The next run is due everySeconds from now, whichever worker takes it.
    await this.prisma.$executeRaw`
      UPDATE job_leases
      SET locked_until = now() + ${job.everySeconds}::int * interval '1 second',
          last_finished_at = now(), last_result = ${result.slice(0, 500)}
      WHERE name = ${job.name}`;
  }
}
