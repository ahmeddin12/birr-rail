import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const DATABASE_URL = 'postgresql://birrrail:s3cret-pw@127.0.0.1:5440/payments';
const SANDBOX_SECRET = 'sandbox-webhook-secret-0123456789abcdef';
const CHAPA_TEST_KEY = 'CHASECK_TEST-abcdefghijklmnopqrstuvwxyz';
const CHAPA_WEBHOOK_SECRET = 'dashboard-secret-hash-1234';

/** The required settings; each test adds what it is about. */
const SIGNING_KEY = 'webhook-signing-key-0123456789abcdef0123';
const base = {
  BIRRRAIL_DATABASE_URL: DATABASE_URL,
  BIRRRAIL_SANDBOX_WEBHOOK_SECRET: SANDBOX_SECRET,
  BIRRRAIL_WEBHOOK_SIGNING_KEY: SIGNING_KEY,
};

describe('parseEnv', () => {
  it('accepts a minimal valid environment and applies defaults', () => {
    expect(parseEnv(base)).toEqual({
      NODE_ENV: 'development',
      BIRRRAIL_PORT: 3000,
      BIRRRAIL_DATABASE_URL: DATABASE_URL,
      BIRRRAIL_LOG_LEVEL: 'info',
      BIRRRAIL_PAYMENT_TTL_MINUTES: 30,
      BIRRRAIL_IDEMPOTENCY_LEASE_SECONDS: 60,
      BIRRRAIL_WORKER_LEASE_SECONDS: 60,
      BIRRRAIL_WORKER_POLL_MS: 1_000,
      BIRRRAIL_WEBHOOK_MAX_ATTEMPTS: 10,
      BIRRRAIL_STUCK_AFTER_SECONDS: 300,
      BIRRRAIL_IDEMPOTENCY_RETENTION_HOURS: 24,
      BIRRRAIL_WEBHOOK_RETENTION_DAYS: 30,
      BIRRRAIL_CONSOLE_SESSION_HOURS: 8,
      BIRRRAIL_OUTBOX_MAX_ATTEMPTS: 12,
      BIRRRAIL_SANDBOX_CHECKOUT_URL: 'http://localhost:3000/sandbox/checkout',
      BIRRRAIL_SANDBOX_WEBHOOK_URL: 'http://localhost:3000/v1/webhooks/sandbox',
      BIRRRAIL_SANDBOX_SLOW_MS: 3_000,
      BIRRRAIL_SANDBOX_WEBHOOK_SECRET: SANDBOX_SECRET,
      BIRRRAIL_WEBHOOK_SIGNING_KEY: SIGNING_KEY,
      BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: false,
      BIRRRAIL_RATE_LIMIT_PER_IP: 600,
      BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP: 10,
      BIRRRAIL_RATE_LIMIT_PER_MERCHANT: 600,
      // Not behind any proxy unless told: X-Forwarded-For is ignored.
      BIRRRAIL_TRUST_PROXY_HOPS: 0,
    });
  });

  it('refuses an idempotency lease too short to cover a provider call', () => {
    expect(() => parseEnv({ ...base, BIRRRAIL_IDEMPOTENCY_LEASE_SECONDS: '1' })).toThrow(
      /BIRRRAIL_IDEMPOTENCY_LEASE_SECONDS/,
    );
  });

  it('coerces the port from its string form', () => {
    const env = parseEnv({ ...base, BIRRRAIL_PORT: '8080' });
    expect(env.BIRRRAIL_PORT).toBe(8080);
  });

  it('rejects a missing database URL', () => {
    expect(() => parseEnv({ BIRRRAIL_SANDBOX_WEBHOOK_SECRET: SANDBOX_SECRET })).toThrow(
      /BIRRRAIL_DATABASE_URL/,
    );
  });

  it('rejects a database URL that is not Postgres', () => {
    expect(() =>
      parseEnv({ ...base, BIRRRAIL_DATABASE_URL: 'mysql://u:p@127.0.0.1/payments' }),
    ).toThrow(/BIRRRAIL_DATABASE_URL/);
  });

  it.each(['0', '65536', '3000.5', 'abc'])('rejects port %s', (port) => {
    expect(() => parseEnv({ ...base, BIRRRAIL_PORT: port })).toThrow(/BIRRRAIL_PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('rejects an unknown log level', () => {
    expect(() => parseEnv({ ...base, BIRRRAIL_LOG_LEVEL: 'verbose' })).toThrow(
      /BIRRRAIL_LOG_LEVEL/,
    );
  });

  it('never echoes the rejected value, which may contain a password', () => {
    const message = errorMessageOf(() =>
      parseEnv({ ...base, BIRRRAIL_DATABASE_URL: 'mysql://birrrail:s3cret-pw@127.0.0.1/payments' }),
    );
    expect(message).toContain('BIRRRAIL_DATABASE_URL');
    expect(message).not.toContain('s3cret-pw');
  });

  describe('Sandbox URLs', () => {
    it('follow BIRRRAIL_PORT when not set, so the Sandbox never posts to another app', () => {
      const env = parseEnv({ ...base, BIRRRAIL_PORT: '3004' });
      expect(env.BIRRRAIL_SANDBOX_CHECKOUT_URL).toBe('http://localhost:3004/sandbox/checkout');
      expect(env.BIRRRAIL_SANDBOX_WEBHOOK_URL).toBe('http://localhost:3004/v1/webhooks/sandbox');
    });

    it('treat empty values, as in NAME= in .env, as not set', () => {
      const env = parseEnv({
        ...base,
        BIRRRAIL_PORT: '3004',
        BIRRRAIL_SANDBOX_CHECKOUT_URL: '',
        BIRRRAIL_SANDBOX_WEBHOOK_URL: '',
      });
      expect(env.BIRRRAIL_SANDBOX_WEBHOOK_URL).toBe('http://localhost:3004/v1/webhooks/sandbox');
    });

    it('use explicit values as given, e.g. behind a proxy', () => {
      const env = parseEnv({
        ...base,
        BIRRRAIL_SANDBOX_CHECKOUT_URL: 'https://sandbox.example/checkout',
        BIRRRAIL_SANDBOX_WEBHOOK_URL: 'http://api.internal:8080/v1/webhooks/sandbox',
      });
      expect(env.BIRRRAIL_SANDBOX_CHECKOUT_URL).toBe('https://sandbox.example/checkout');
      expect(env.BIRRRAIL_SANDBOX_WEBHOOK_URL).toBe('http://api.internal:8080/v1/webhooks/sandbox');
    });

    it('refuse a URL that is not http(s)', () => {
      expect(() =>
        parseEnv({ ...base, BIRRRAIL_SANDBOX_WEBHOOK_URL: 'file:///etc/passwd' }),
      ).toThrow(/BIRRRAIL_SANDBOX_WEBHOOK_URL/);
    });
  });

  describe('outbound webhooks', () => {
    it('require a signing key of at least 32 characters', () => {
      expect(() => parseEnv({ ...base, BIRRRAIL_WEBHOOK_SIGNING_KEY: undefined })).toThrow(
        /BIRRRAIL_WEBHOOK_SIGNING_KEY/,
      );
      expect(() => parseEnv({ ...base, BIRRRAIL_WEBHOOK_SIGNING_KEY: 'short' })).toThrow(
        /BIRRRAIL_WEBHOOK_SIGNING_KEY/,
      );
    });

    it('allow private targets in development when asked', () => {
      expect(
        parseEnv({ ...base, BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' })
          .BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS,
      ).toBe(true);
    });

    it('refuse to start in production with SSRF protection switched off', () => {
      expect(() =>
        parseEnv({
          ...base,
          NODE_ENV: 'production',
          BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true',
        }),
      ).toThrow(/BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS/);
    });
  });

  it('requires the sandbox webhook secret, at least 32 characters long', () => {
    expect(() => parseEnv({ BIRRRAIL_DATABASE_URL: DATABASE_URL })).toThrow(
      /BIRRRAIL_SANDBOX_WEBHOOK_SECRET/,
    );
    expect(() => parseEnv({ ...base, BIRRRAIL_SANDBOX_WEBHOOK_SECRET: 'too-short' })).toThrow(
      /BIRRRAIL_SANDBOX_WEBHOOK_SECRET/,
    );
  });

  describe('Chapa', () => {
    it('is off unless configured', () => {
      const env = parseEnv(base);
      expect(env.BIRRRAIL_CHAPA_SECRET_KEY).toBeUndefined();
      expect(env.BIRRRAIL_CHAPA_WEBHOOK_SECRET).toBeUndefined();
    });

    it('accepts a test key together with a webhook secret', () => {
      const env = parseEnv({
        ...base,
        BIRRRAIL_CHAPA_SECRET_KEY: CHAPA_TEST_KEY,
        BIRRRAIL_CHAPA_WEBHOOK_SECRET: CHAPA_WEBHOOK_SECRET,
      });
      expect(env.BIRRRAIL_CHAPA_SECRET_KEY).toBe(CHAPA_TEST_KEY);
    });

    it('refuses to start with a live key, and never echoes it', () => {
      const live = 'CHASECK-liveKeyThatMustNeverBeLogged';
      const message = errorMessageOf(() =>
        parseEnv({
          ...base,
          BIRRRAIL_CHAPA_SECRET_KEY: live,
          BIRRRAIL_CHAPA_WEBHOOK_SECRET: CHAPA_WEBHOOK_SECRET,
        }),
      );
      expect(message).toMatch(/BIRRRAIL_CHAPA_SECRET_KEY/);
      expect(message).toMatch(/refuses live keys/);
      expect(message).not.toContain(live);
    });

    it.each([
      ['a key without a webhook secret', { BIRRRAIL_CHAPA_SECRET_KEY: CHAPA_TEST_KEY }],
      ['a webhook secret without a key', { BIRRRAIL_CHAPA_WEBHOOK_SECRET: CHAPA_WEBHOOK_SECRET }],
    ])('refuses %s', (_case, chapa) => {
      expect(() => parseEnv({ ...base, ...chapa })).toThrow(/BIRRRAIL_CHAPA_WEBHOOK_SECRET/);
    });

    it('treats empty values, as in NAME= in .env, as not configured', () => {
      const env = parseEnv({
        ...base,
        BIRRRAIL_CHAPA_SECRET_KEY: '',
        BIRRRAIL_CHAPA_WEBHOOK_SECRET: '',
      });
      expect(env.BIRRRAIL_CHAPA_SECRET_KEY).toBeUndefined();
    });
  });

  describe('operations', () => {
    it('leave metrics and error tracking off unless configured', () => {
      const env = parseEnv({ ...base, BIRRRAIL_METRICS_TOKEN: '', BIRRRAIL_SENTRY_DSN: '' });
      expect(env.BIRRRAIL_METRICS_TOKEN).toBeUndefined();
      expect(env.BIRRRAIL_SENTRY_DSN).toBeUndefined();
    });

    it('refuse a metrics token short enough to guess', () => {
      expect(() => parseEnv({ ...base, BIRRRAIL_METRICS_TOKEN: 'short' })).toThrow(
        /BIRRRAIL_METRICS_TOKEN/,
      );
    });

    it('send errors to Sentry over https only', () => {
      expect(() =>
        parseEnv({ ...base, BIRRRAIL_SENTRY_DSN: 'http://key@sentry.example/1' }),
      ).toThrow(/BIRRRAIL_SENTRY_DSN/);
      expect(
        parseEnv({ ...base, BIRRRAIL_SENTRY_DSN: 'https://key@sentry.example/1' })
          .BIRRRAIL_SENTRY_DSN,
      ).toBe('https://key@sentry.example/1');
    });
  });
});

function errorMessageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected function to throw');
}
