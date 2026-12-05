import {
  ApiError,
  type BirrRailError,
  ConnectionError,
  TimeoutError,
  errorFromResponse,
} from './errors.js';
import { VERSION } from './version.js';

export interface TransportConfig {
  apiKey: string;
  baseUrl: URL;
  timeoutMs: number;
  maxRetries: number;
  fetch: typeof fetch;
  /** Waits between attempts. */
  sleep: (ms: number) => Promise<void>;
  /** A number in [0, 1), for jitter. */
  random: () => number;
}

export interface ApiRequest {
  method: 'GET' | 'POST';
  /** Starts with /v1/. Path segments taken from callers must already be encoded. */
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  /** Sent on every attempt, so a retry is recognised as the same request, never a second one. */
  idempotencyKey?: string;
}

type Attempt =
  | { ok: true; body: unknown }
  | { ok: false; error: BirrRailError; retry: { afterMs: number | null } | null };

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
/** The API asking for a longer wait is left to the caller rather than blocking their request. */
const MAX_RETRY_AFTER_MS = 60_000;

/** Exponential backoff with jitter: half the step fixed, half random, so clients spread out. */
export function backoffMs(attempt: number, random: number): number {
  const step = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
  return Math.round(step / 2 + (random * step) / 2);
}

/** Retry-After in seconds. The HTTP-date form is not used by the API and is ignored. */
function retryAfterMs(header: string | null): number | null {
  return header !== null && /^\d{1,6}$/.test(header) ? Number(header) * 1000 : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isTimeout(cause: unknown): boolean {
  return (
    typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'TimeoutError'
  );
}

/** Sends requests to the API: authentication, timeouts, retries and error mapping. */
export class Transport {
  constructor(private readonly config: TransportConfig) {}

  async request<T>(request: ApiRequest): Promise<T> {
    const url = this.urlFor(request);
    const init = this.initFor(request);
    for (let attempt = 0; ; attempt += 1) {
      const result = await this.attempt(url, init, request.idempotencyKey ?? null);
      if (result.ok) {
        return result.body as T;
      }
      if (result.retry === null || attempt >= this.config.maxRetries) {
        throw result.error;
      }
      await this.config.sleep(result.retry.afterMs ?? backoffMs(attempt, this.config.random()));
    }
  }

  private urlFor(request: ApiRequest): URL {
    const url = new URL(this.config.baseUrl.href);
    url.pathname = `${this.config.baseUrl.pathname.replace(/\/+$/, '')}${request.path}`;
    for (const [name, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    return url;
  }

  private initFor(request: ApiRequest): RequestInit {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json',
      'User-Agent': `birr-rail-sdk-node/${VERSION}`,
    };
    if (request.idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = request.idempotencyKey;
    }
    let body: string | undefined;
    if (request.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(request.body);
    }
    // The API never redirects. Following one could carry the API key somewhere else.
    return { method: request.method, headers, body, redirect: 'error' };
  }

  private async attempt(
    url: URL,
    init: RequestInit,
    idempotencyKey: string | null,
  ): Promise<Attempt> {
    let response: Response;
    let text: string;
    try {
      response = await this.config.fetch(url, {
        ...init,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      text = await response.text();
    } catch (cause) {
      // The request may or may not have reached the API. Only a retry with the same key is safe.
      const timedOut = isTimeout(cause);
      const ErrorClass = timedOut ? TimeoutError : ConnectionError;
      const error = new ErrorClass({
        message: timedOut
          ? `No answer from the API within ${String(this.config.timeoutMs)} ms.`
          : 'Could not reach the API.',
        status: null,
        type: 'connection_error',
        code: timedOut ? 'timeout' : 'connection_failed',
        requestId: null,
        details: null,
        idempotencyKey,
        cause,
      });
      return { ok: false, error, retry: { afterMs: null } };
    }

    const requestId = response.headers.get('request-id');
    const body = parseJson(text);
    if (response.ok) {
      if (body === undefined) {
        const error = new ApiError({
          message: `The API answered HTTP ${String(response.status)} with a body that is not JSON.`,
          status: response.status,
          type: 'api_error',
          code: 'unexpected_response',
          requestId,
          details: null,
          idempotencyKey,
        });
        return { ok: false, error, retry: null };
      }
      return { ok: true, body };
    }

    const error = errorFromResponse(response.status, body, requestId, idempotencyKey);
    return { ok: false, error, retry: this.retryFor(response, error) };
  }

  private retryFor(response: Response, error: BirrRailError): { afterMs: number | null } | null {
    // A stored answer for this Idempotency-Key: asking again only replays it.
    if (response.headers.get('idempotent-replayed') === 'true') return null;
    const { status } = response;
    const retryable =
      (status >= 500 && error.code !== 'idempotent_request_interrupted') ||
      status === 429 ||
      (status === 409 && error.code === 'idempotency_key_in_use');
    if (!retryable) return null;
    const afterMs = retryAfterMs(response.headers.get('retry-after'));
    if (afterMs !== null && afterMs > MAX_RETRY_AFTER_MS) return null;
    return { afterMs };
  }
}
