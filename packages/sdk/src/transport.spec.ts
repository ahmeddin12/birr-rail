import { describe, expect, it } from 'vitest';
import {
  ApiError,
  AuthenticationError,
  BirrRailError,
  ConnectionError,
  IdempotencyError,
  InvalidRequestError,
  NotFoundError,
  PermissionError,
  RateLimitError,
  TimeoutError,
} from './errors.js';
import { API_KEY, PAYMENT, type Reply, apiError, json, scriptedFetch } from './test-fetch.js';
import { type ApiRequest, Transport, type TransportConfig, backoffMs } from './transport.js';
import { VERSION } from './version.js';

const CREATE: ApiRequest = {
  method: 'POST',
  path: '/v1/payments',
  body: { amount_minor: 45_050 },
  idempotencyKey: 'order-1042',
};

function setup(replies: Reply[], overrides: Partial<TransportConfig> = {}) {
  const { fetch, sent } = scriptedFetch(...replies);
  const delays: number[] = [];
  const transport = new Transport({
    apiKey: API_KEY,
    baseUrl: new URL('https://api.test'),
    timeoutMs: 1_000,
    maxRetries: 2,
    fetch,
    sleep: (ms) => {
      delays.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    ...overrides,
  });
  return { transport, sent, delays };
}

async function failure(promise: Promise<unknown>): Promise<BirrRailError> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(BirrRailError);
  return error as BirrRailError;
}

describe('Transport.request', () => {
  it('sends the key, the Idempotency-Key and a JSON body, and refuses redirects', async () => {
    const { transport, sent } = setup([json(201, PAYMENT)]);
    await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
    expect(sent).toEqual([
      {
        url: 'https://api.test/v1/payments',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          Accept: 'application/json',
          'User-Agent': `birr-rail-sdk-node/${VERSION}`,
          'Idempotency-Key': 'order-1042',
          'Content-Type': 'application/json',
        },
        body: '{"amount_minor":45050}',
        redirect: 'error',
      },
    ]);
  });

  it('keeps a path prefix in baseUrl and leaves out query values that are not set', async () => {
    const { transport, sent } = setup([json(200, PAYMENT)], {
      baseUrl: new URL('https://api.test/birr-rail/'),
    });
    await transport.request({
      method: 'GET',
      path: '/v1/payments',
      query: { status: 'failed', cursor: undefined },
    });
    expect(sent[0]?.url).toBe('https://api.test/birr-rail/v1/payments?status=failed');
    expect(sent[0]?.headers).not.toHaveProperty('Idempotency-Key');
    expect(sent[0]?.headers).not.toHaveProperty('Content-Type');
  });

  describe('retries, always with the same Idempotency-Key', () => {
    it('after a network error', async () => {
      const { transport, sent, delays } = setup([
        new TypeError('fetch failed'),
        json(201, PAYMENT),
      ]);
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(sent.map((request) => request.headers['Idempotency-Key'])).toEqual([
        'order-1042',
        'order-1042',
      ]);
      expect(delays).toEqual([backoffMs(0, 0.5)]);
    });

    it('after a 5xx', async () => {
      const { transport, sent } = setup([
        apiError(503, 'api_error', 'internal_error'),
        json(201, PAYMENT),
      ]);
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(sent).toHaveLength(2);
      expect(sent[1]?.headers['Idempotency-Key']).toBe('order-1042');
    });

    it('after a timeout', async () => {
      const { transport, sent } = setup(['hang', json(201, PAYMENT)], { timeoutMs: 20 });
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(sent.map((request) => request.headers['Idempotency-Key'])).toEqual([
        'order-1042',
        'order-1042',
      ]);
    });

    it('after the key was busy, waiting as long as Retry-After asks', async () => {
      const { transport, delays } = setup([
        apiError(409, 'idempotency_error', 'idempotency_key_in_use', { 'Retry-After': '1' }),
        json(201, PAYMENT),
      ]);
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(delays).toEqual([1_000]);
    });

    it('after being rate limited, waiting as long as Retry-After asks', async () => {
      const { transport, delays } = setup([
        apiError(429, 'rate_limit_error', 'rate_limited', { 'Retry-After': '2' }),
        json(201, PAYMENT),
      ]);
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(delays).toEqual([2_000]);
    });

    it('after a 5xx whose body is not JSON, such as a proxy error page', async () => {
      const { transport, sent } = setup([
        new Response('<html>Bad gateway</html>', {
          status: 502,
          headers: { 'Request-Id': 'req_1' },
        }),
        json(201, PAYMENT),
      ]);
      await expect(transport.request(CREATE)).resolves.toEqual(PAYMENT);
      expect(sent).toHaveLength(2);
    });
  });

  it('throws a RateLimitError when the limit outlasts the retries', async () => {
    const limited = () => apiError(429, 'rate_limit_error', 'rate_limited', { 'Retry-After': '1' });
    const { transport, sent } = setup([limited(), limited(), limited()]);
    const error = await failure(transport.request(CREATE));
    expect(error).toBeInstanceOf(RateLimitError);
    expect(error).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(sent).toHaveLength(3);
  });

  it('gives up after maxRetries and throws the last error, carrying the key to retry with later', async () => {
    const { transport, sent, delays } = setup([
      apiError(503, 'api_error', 'first'),
      apiError(503, 'api_error', 'second'),
      apiError(503, 'api_error', 'third'),
    ]);
    const error = await failure(transport.request(CREATE));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 503,
      code: 'third',
      requestId: 'req_third',
      idempotencyKey: 'order-1042',
    });
    expect(sent).toHaveLength(3);
    expect(delays).toEqual([backoffMs(0, 0.5), backoffMs(1, 0.5)]);
  });

  it('makes one attempt when maxRetries is 0, and reports a timeout as a TimeoutError', async () => {
    const { transport, sent } = setup(['hang'], { maxRetries: 0, timeoutMs: 20 });
    const error = await failure(transport.request(CREATE));
    expect(error).toBeInstanceOf(TimeoutError);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error).toMatchObject({
      status: null,
      type: 'connection_error',
      code: 'timeout',
      requestId: null,
      idempotencyKey: 'order-1042',
    });
    expect(sent).toHaveLength(1);
  });

  it('reports a network failure as a ConnectionError with the cause attached', async () => {
    const cause = new TypeError('fetch failed');
    const { transport } = setup([cause], { maxRetries: 0 });
    const error = await failure(transport.request(CREATE));
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error).not.toBeInstanceOf(TimeoutError);
    expect(error).toMatchObject({ code: 'connection_failed', cause });
  });

  describe('does not retry', () => {
    it.each([
      [400, 'invalid_request_error', InvalidRequestError],
      [401, 'authentication_error', AuthenticationError],
      [403, 'permission_error', PermissionError],
      [404, 'not_found_error', NotFoundError],
      [422, 'idempotency_error', IdempotencyError],
    ])('a %i %s, and throws it as its own class', async (status, type, ErrorClass) => {
      const { transport, sent } = setup([apiError(status, type, 'the_code')]);
      const error = await failure(transport.request(CREATE));
      expect(error).toBeInstanceOf(ErrorClass);
      expect(error).toMatchObject({
        status,
        type,
        code: 'the_code',
        message: 'the_code happened',
        requestId: 'req_the_code',
        details: null,
      });
      expect(error.name).toBe(ErrorClass.name);
      expect(sent).toHaveLength(1);
    });

    it('a stored answer replayed for this key: asking again gets the same answer', async () => {
      const { transport, sent } = setup([
        apiError(500, 'api_error', 'internal_error', { 'Idempotent-Replayed': 'true' }),
      ]);
      await failure(transport.request(CREATE));
      expect(sent).toHaveLength(1);
    });

    it('an interrupted earlier request: its outcome is recorded as unknown for good', async () => {
      const { transport, sent } = setup([
        apiError(500, 'api_error', 'idempotent_request_interrupted'),
      ]);
      await failure(transport.request(CREATE));
      expect(sent).toHaveLength(1);
    });

    it('when Retry-After asks for longer than a minute', async () => {
      const { transport, sent } = setup([
        apiError(409, 'idempotency_error', 'idempotency_key_in_use', { 'Retry-After': '120' }),
      ]);
      const error = await failure(transport.request(CREATE));
      expect(error).toBeInstanceOf(IdempotencyError);
      expect(sent).toHaveLength(1);
    });

    it('a 2xx whose body is not JSON', async () => {
      const { transport, sent } = setup([new Response('ok', { status: 200 })]);
      const error = await failure(transport.request(CREATE));
      expect(error).toMatchObject({ status: 200, code: 'unexpected_response' });
      expect(sent).toHaveLength(1);
    });
  });

  it('turns an error body it does not recognise into an ApiError with the status and request id', async () => {
    const { transport } = setup(
      [new Response('Not here', { status: 404, headers: { 'Request-Id': 'req_proxy' } })],
      { maxRetries: 0 },
    );
    const error = await failure(transport.request(CREATE));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      code: 'unexpected_response',
      requestId: 'req_proxy',
    });
  });
});

describe('backoffMs', () => {
  it('doubles each attempt, with up to half of each step random', () => {
    expect(backoffMs(0, 0)).toBe(250);
    expect(backoffMs(0, 0.999)).toBe(500);
    expect(backoffMs(1, 0)).toBe(500);
    expect(backoffMs(2, 0)).toBe(1_000);
  });

  it('stops growing at 8 seconds', () => {
    expect(backoffMs(10, 0)).toBe(4_000);
    expect(backoffMs(10, 0.999)).toBe(7_996);
  });
});
