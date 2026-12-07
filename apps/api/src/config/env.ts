import { CHAPA_TEST_SECRET_KEY_PREFIX, isChapaTestSecretKey } from '@birr-rail/provider-kit';
import { z } from 'zod';

export const ENV = Symbol('ENV');

/** An unset variable and an empty one (`NAME=` in .env) both mean: not configured. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    BIRRRAIL_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    BIRRRAIL_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    BIRRRAIL_LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** How long a customer has to pay before the payment may expire. */
    BIRRRAIL_PAYMENT_TTL_MINUTES: z.coerce.number().int().min(1).max(1_440).default(30),
    /** How long a request may hold an Idempotency-Key. Must exceed the slowest provider call. */
    BIRRRAIL_IDEMPOTENCY_LEASE_SECONDS: z.coerce.number().int().min(5).max(3_600).default(60),
    /**
     * How long a worker holds a claimed event. Must exceed the slowest call it makes (provider
     * calls and webhook deliveries time out after 10 seconds), or two workers could overlap.
     */
    BIRRRAIL_WORKER_LEASE_SECONDS: z.coerce.number().int().min(15).max(3_600).default(60),
    /** How long an idle worker waits before looking for new events again. */
    BIRRRAIL_WORKER_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
    /** Attempts per webhook event before it is marked dead for a person to look at. */
    BIRRRAIL_WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(10),
    /**
     * How old a payment still created, or a refund still pending, must be before the jobs ask
     * the provider about it. Longer than any request that could still be working on it.
     */
    BIRRRAIL_STUCK_AFTER_SECONDS: z.coerce.number().int().min(60).max(86_400).default(300),
    /** How long an Idempotency-Key is remembered. After that a retry counts as a new request. */
    BIRRRAIL_IDEMPOTENCY_RETENTION_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    /** How long processed provider webhooks, which can hold customer details, are kept. */
    BIRRRAIL_WEBHOOK_RETENTION_DAYS: z.coerce.number().int().min(4).max(3_650).default(30),
    /** How long a Console sign-in lasts. Fixed from sign-in: using the Console does not extend it. */
    BIRRRAIL_CONSOLE_SESSION_HOURS: z.coerce.number().int().min(1).max(24).default(8),
    /** Delivery attempts per outbox event before it is marked dead (about 3.5 hours at the default). */
    BIRRRAIL_OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(12),
    /** Where customers open a sandbox checkout. Defaults to this API, on BIRRRAIL_PORT. */
    BIRRRAIL_SANDBOX_CHECKOUT_URL: optional(z.url({ protocol: /^https?$/ })),
    /** Where the Sandbox posts its webhooks. Defaults to this API, on BIRRRAIL_PORT. */
    BIRRRAIL_SANDBOX_WEBHOOK_URL: optional(z.url({ protocol: /^https?$/ })),
    BIRRRAIL_SANDBOX_SLOW_MS: z.coerce.number().int().min(0).max(30_000).default(3_000),
    /** Signs the Sandbox's webhooks. Required: a default would be a secret everyone knows. */
    BIRRRAIL_SANDBOX_WEBHOOK_SECRET: z.string().min(32),
    /** Master key from which each merchant's webhook signing secret is derived. Never logged. */
    BIRRRAIL_WEBHOOK_SIGNING_KEY: z.string().min(32),
    /** Development and tests only: allow private, loopback and plain-http webhook URLs. */
    BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: z.stringbool().default(false),
    /** Chapa in test mode, optional. Without it, payments can use only the Sandbox. */
    BIRRRAIL_CHAPA_SECRET_KEY: optional(
      z
        .string()
        .refine(
          isChapaTestSecretKey,
          `must be a Chapa test key (${CHAPA_TEST_SECRET_KEY_PREFIX}…): Birr Rail is sandbox-only and refuses live keys`,
        ),
    ),
    /** The "secret hash" from Chapa's dashboard webhook settings. Chapa signs webhooks with it. */
    BIRRRAIL_CHAPA_WEBHOOK_SECRET: optional(z.string().min(16)),
    /** Requests per minute from one client address, on everything but health checks and metrics. */
    BIRRRAIL_RATE_LIMIT_PER_IP: z.coerce.number().int().min(1).max(1_000_000).default(600),
    /** Console sign-in attempts per minute from one client address. */
    BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP: z.coerce.number().int().min(1).max(1_000_000).default(10),
    /** Authenticated requests per minute for one merchant. */
    BIRRRAIL_RATE_LIMIT_PER_MERCHANT: z.coerce.number().int().min(1).max(1_000_000).default(600),
    /**
     * How many proxies in front of the API to believe about the client's address
     * (X-Forwarded-For). 0: none, so a client cannot claim another address to dodge a limit.
     */
    BIRRRAIL_TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    /** Bearer token for GET /metrics. Unset: the endpoint does not exist. */
    BIRRRAIL_METRICS_TOKEN: optional(z.string().min(32)),
    /** Sentry project DSN. Unset: no error leaves the server. */
    BIRRRAIL_SENTRY_DSN: optional(z.url({ protocol: /^https$/ })),
  })
  .refine(
    (env) =>
      (env.BIRRRAIL_CHAPA_SECRET_KEY === undefined) ===
      (env.BIRRRAIL_CHAPA_WEBHOOK_SECRET === undefined),
    {
      path: ['BIRRRAIL_CHAPA_WEBHOOK_SECRET'],
      message: 'set together with BIRRRAIL_CHAPA_SECRET_KEY: Chapa needs both or neither',
    },
  )
  .refine((env) => !(env.NODE_ENV === 'production' && env.BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS), {
    path: ['BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS'],
    message: 'must not be enabled in production: it switches off SSRF protection',
  })
  // Derived from the port rather than fixed to 3000: moving the API to another port must not
  // leave the Sandbox posting webhooks to whatever else listens on 3000.
  .transform((env) => ({
    ...env,
    BIRRRAIL_SANDBOX_CHECKOUT_URL:
      env.BIRRRAIL_SANDBOX_CHECKOUT_URL ?? `http://localhost:${env.BIRRRAIL_PORT}/sandbox/checkout`,
    BIRRRAIL_SANDBOX_WEBHOOK_URL:
      env.BIRRRAIL_SANDBOX_WEBHOOK_URL ??
      `http://localhost:${env.BIRRRAIL_PORT}/v1/webhooks/sandbox`,
  }));

export type Env = z.infer<typeof envSchema>;

/**
 * Validates configuration at startup so a misconfigured process fails fast.
 * Errors name the variable but never echo its value: database URLs carry passwords.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
