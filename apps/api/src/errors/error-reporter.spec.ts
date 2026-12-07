import * as Sentry from '@sentry/node';
import { describe, expect, it, vi } from 'vitest';
import { createErrorReporter, scrubEvent } from './error-reporter.js';

vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/node')>()),
  init: vi.fn(),
  captureException: vi.fn(),
}));

describe('createErrorReporter', () => {
  it('sends nothing anywhere without a DSN', () => {
    const reporter = createErrorReporter({
      BIRRRAIL_SENTRY_DSN: undefined,
      NODE_ENV: 'production',
    });
    reporter.report(new Error('boom'));
    expect(Sentry.init).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('starts Sentry with a DSN, without personal data, tracing or breadcrumbs', () => {
    const reporter = createErrorReporter({
      BIRRRAIL_SENTRY_DSN: 'https://public@sentry.example/1',
      NODE_ENV: 'production',
    });
    const options = vi.mocked(Sentry.init).mock.calls[0]?.[0];
    expect(options).toMatchObject({
      dsn: 'https://public@sentry.example/1',
      defaultIntegrations: false,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
    });
    expect(options).not.toHaveProperty('tracesSampleRate');
    expect(options?.beforeBreadcrumb?.({ message: 'GET /v1/payments' }, undefined)).toBeNull();

    const error = new Error('boom');
    reporter.report(error);
    expect(Sentry.captureException).toHaveBeenCalledWith(error, { tags: {} });
  });
});

describe('scrubEvent', () => {
  it('keeps the error and drops the request, the user, breadcrumbs and extra data', () => {
    const event = scrubEvent({
      exception: { values: [{ type: 'Error', value: 'boom' }] },
      tags: { request_id: 'req_1' },
      request: { headers: { authorization: 'Bearer brk_test_secret' }, data: '{"email":"a@b.c"}' },
      user: { email: 'abebe@example.com' },
      breadcrumbs: [{ message: 'phone 0911223344' }],
      extra: { body: 'anything' },
    });
    expect(event).toEqual({
      exception: { values: [{ type: 'Error', value: 'boom' }] },
      tags: { request_id: 'req_1' },
    });
  });
});
