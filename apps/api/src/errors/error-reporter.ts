import * as Sentry from '@sentry/node';
import type { Env } from '../config/env.js';
import { logContextFields } from '../logging/work-context.js';

/** Where unexpected errors go besides the logs: Sentry when configured, nowhere otherwise. */
export interface ErrorReporter {
  report(error: unknown): void;
  /** Sends what is still queued. Called on shutdown. */
  flush(): Promise<void>;
}

export const ERROR_REPORTER = Symbol('ERROR_REPORTER');

const NO_REPORTER: ErrorReporter = {
  report: () => undefined,
  flush: () => Promise.resolve(),
};

/**
 * What may leave the server: the error, its stack and our two ids. Requests (headers carry API
 * keys, bodies carry customers' details), user data and breadcrumbs (URLs, log lines) do not.
 */
export function scrubEvent<T extends Sentry.Event>(event: T): T {
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  delete event.extra;
  return event;
}

/** Sentry if BIRRRAIL_SENTRY_DSN is set; otherwise a reporter that does nothing. */
export function createErrorReporter(
  env: Pick<Env, 'BIRRRAIL_SENTRY_DSN' | 'NODE_ENV'>,
): ErrorReporter {
  if (env.BIRRRAIL_SENTRY_DSN === undefined) return NO_REPORTER;

  Sentry.init({
    dsn: env.BIRRRAIL_SENTRY_DSN,
    environment: env.NODE_ENV,
    // Collect nothing about people or requests. The defaults collect all of it.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
    },
    includeServerName: false,
    // Errors only: no tracing, and none of the default integrations that would instrument
    // HTTP and record requests.
    defaultIntegrations: false,
    integrations: [
      Sentry.linkedErrorsIntegration(),
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration(),
    ],
    beforeBreadcrumb: () => null,
    beforeSend: scrubEvent,
  });
  return {
    report: (error) => {
      // The ids that find the log lines for this error.
      Sentry.captureException(error, { tags: logContextFields() });
    },
    flush: async () => {
      await Sentry.close(2_000);
    },
  };
}
