import { setTimeout as delay } from 'node:timers/promises';
import { Payments } from './payments.js';
import { Refunds } from './refunds.js';
import { Transport } from './transport.js';
import { webhooks } from './webhooks.js';

export interface ClientOptions {
  /** A Birr Rail API key, brk_test_…. Keep it on your server: never send it to a browser. */
  apiKey: string;
  /** Where the Birr Rail API runs, e.g. https://sandbox.example.com. http only for localhost. */
  baseUrl: string;
  /** How long one attempt may take. Default 30 000 ms. */
  timeoutMs?: number;
  /** Retries after a network error, a timeout, a 5xx or a busy Idempotency-Key. Default 2. */
  maxRetries?: number;
  /** A fetch to use instead of the global one. */
  fetch?: typeof fetch;
}

const API_KEY = /^brk_test_[A-Za-z0-9_-]+$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function checkApiKey(apiKey: unknown): string {
  // The message never repeats the value: it may be a real secret pasted into the wrong place.
  if (typeof apiKey !== 'string' || apiKey === '') {
    throw new TypeError('apiKey is missing. Pass your Birr Rail API key (brk_test_…).');
  }
  if (!API_KEY.test(apiKey)) {
    throw new TypeError(
      'apiKey is not a Birr Rail API key: it should start with brk_test_. Birr Rail is sandbox only.',
    );
  }
  return apiKey;
}

function checkBaseUrl(baseUrl: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(baseUrl));
  } catch {
    throw new TypeError('baseUrl must be an absolute URL, e.g. https://sandbox.example.com.');
  }
  // The API key goes in every request: over plain http, anyone on the path could read it.
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new TypeError('baseUrl must use https. Plain http is allowed only for localhost.');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new TypeError('baseUrl must not carry credentials, a query or a fragment.');
  }
  return url;
}

function checkCount(name: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a whole number from ${String(min)} to ${String(max)}.`);
  }
  return value;
}

/** A client for the Birr Rail API. Create one per API key and reuse it. */
export class Client {
  readonly payments: Payments;
  readonly refunds: Refunds;
  /** Verifies deliveries to your webhook endpoint. Needs no API key. */
  readonly webhooks = webhooks;

  constructor(options: ClientOptions) {
    const transport = new Transport({
      apiKey: checkApiKey(options.apiKey),
      baseUrl: checkBaseUrl(options.baseUrl),
      timeoutMs: checkCount('timeoutMs', options.timeoutMs ?? 30_000, 1, 600_000),
      maxRetries: checkCount('maxRetries', options.maxRetries ?? 2, 0, 10),
      fetch: options.fetch ?? globalThis.fetch,
      sleep: (ms) => delay(ms),
      random: Math.random,
    });
    this.payments = new Payments(transport);
    this.refunds = new Refunds(transport);
  }
}
