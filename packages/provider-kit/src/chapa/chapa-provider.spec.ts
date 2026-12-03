import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { InvalidWebhookError, ProviderUnavailableError } from '../provider.js';
import {
  ChapaProvider,
  type ChapaProviderOptions,
  isChapaTestSecretKey,
} from './chapa-provider.js';

const SECRET_KEY = 'CHASECK_TEST-k3yThatMustNeverAppearInErrors';
const WEBHOOK_SECRET = 'my-dashboard-secret-hash-0123456789';
const TX_REF = '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';

type FetchCall = [url: string, init: RequestInit];

/** A fetch stand-in: HTTP mapping is the unit under test here; there is no database involved. */
function chapaWith(
  respond: () => Response | Promise<Response>,
  options: Partial<ChapaProviderOptions> = {},
) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(respond()),
  );
  const chapa = new ChapaProvider({
    secretKey: SECRET_KEY,
    webhookSecret: WEBHOOK_SECRET,
    fetch: fetchMock as unknown as typeof fetch,
    ...options,
  });
  const lastCall = () => fetchMock.mock.calls.at(-1) as FetchCall;
  return { chapa, fetchMock, lastCall };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const verified = (data: Record<string, unknown>) =>
  json(200, {
    message: 'Payment details',
    status: 'success',
    data: {
      tx_ref: TX_REF,
      status: 'success',
      amount: 450.5,
      currency: 'ETB',
      mode: 'test',
      ...data,
    },
  });

const createInput = { txRef: TX_REF, amountMinor: 45_050, returnUrl: null, metadata: {} };

describe('isChapaTestSecretKey', () => {
  it.each([
    ['a test key', SECRET_KEY, true],
    ['a live key', 'CHASECK-xxxxxxxxxxxxxxxx', false],
    ['a lower-case prefix', 'chaseck_test-xxxx', false],
    ['the prefix alone', 'CHASECK_TEST-', false],
    ['an empty string', '', false],
  ])('%s → %s', (_case, key, expected) => {
    expect(isChapaTestSecretKey(key)).toBe(expected);
  });
});

describe('ChapaProvider construction', () => {
  it('refuses a live key, without echoing it', () => {
    const live = 'CHASECK-liveSecretThatMustNotBeLogged';
    expect(() => new ChapaProvider({ secretKey: live, webhookSecret: WEBHOOK_SECRET })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(live) as string }),
    );
    expect(() => new ChapaProvider({ secretKey: live, webhookSecret: WEBHOOK_SECRET })).toThrow(
      /sandbox-only/,
    );
  });

  it('refuses an empty webhook secret', () => {
    expect(() => new ChapaProvider({ secretKey: SECRET_KEY, webhookSecret: '' })).toThrow(
      /webhook secret/,
    );
  });
});

describe('ChapaProvider.createPayment', () => {
  it('initializes with the amount in birr as a string and our payment id as tx_ref', async () => {
    const { chapa, lastCall } = chapaWith(() =>
      json(200, {
        status: 'success',
        data: { checkout_url: 'https://checkout.chapa.co/checkout/payment/abc' },
      }),
    );

    const result = await chapa.createPayment({
      ...createInput,
      returnUrl: 'https://shop.example/r',
    });

    expect(result).toEqual({
      kind: 'created',
      providerRef: null,
      checkoutUrl: 'https://checkout.chapa.co/checkout/payment/abc',
    });
    const [url, init] = lastCall();
    expect(url).toBe('https://api.chapa.co/v1/transaction/initialize');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${SECRET_KEY}`,
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      amount: '450.50',
      currency: 'ETB',
      tx_ref: TX_REF,
      return_url: 'https://shop.example/r',
    });
  });

  it('sends no merchant metadata to Chapa', async () => {
    const { chapa, lastCall } = chapaWith(() =>
      json(200, { data: { checkout_url: 'https://checkout.chapa.co/x' } }),
    );
    await chapa.createPayment({
      ...createInput,
      metadata: { customer_email: 'abebe@example.com' },
    });
    expect(lastCall()[1].body as string).not.toContain('abebe');
  });

  it("treats a 4xx as a definite refusal, keeping Chapa's message", async () => {
    const { chapa } = chapaWith(() =>
      json(400, { message: 'Transaction reference has been used before', status: 'failed' }),
    );
    expect(await chapa.createPayment(createInput)).toEqual({
      kind: 'rejected',
      code: 'chapa_http_400',
      message: 'Transaction reference has been used before',
    });
  });

  it('does not echo a structured validation message', async () => {
    const { chapa } = chapaWith(() => json(422, { message: { amount: ['is invalid'] } }));
    expect(await chapa.createPayment(createInput)).toMatchObject({
      kind: 'rejected',
      code: 'chapa_http_422',
      message: 'Chapa refused the payment (HTTP 422).',
    });
  });

  it.each([500, 502, 503, 408, 429])('treats HTTP %i as an unknown outcome', async (status) => {
    const { chapa } = chapaWith(() => json(status, { message: 'try later' }));
    await expect(chapa.createPayment(createInput)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('treats a 200 without a checkout URL as an unknown outcome, not a success', async () => {
    const { chapa } = chapaWith(() => json(200, { status: 'success', data: {} }));
    await expect(chapa.createPayment(createInput)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('treats a 200 with a non-JSON body as an unknown outcome', async () => {
    const { chapa } = chapaWith(() => new Response('<html>gateway</html>', { status: 200 }));
    await expect(chapa.createPayment(createInput)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('treats a network error as an unknown outcome, without leaking the key', async () => {
    const { chapa } = chapaWith(() => {
      throw new TypeError('fetch failed');
    });
    const error = await chapa.createPayment(createInput).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect((error as Error).message).not.toContain(SECRET_KEY);
  });

  it('gives up after the timeout and reports an unknown outcome', async () => {
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    const chapa = new ChapaProvider({
      secretKey: SECRET_KEY,
      webhookSecret: WEBHOOK_SECRET,
      timeoutMs: 30,
      fetch: fetchMock as unknown as typeof fetch,
    });
    await expect(chapa.createPayment(createInput)).rejects.toThrow(/timed out/);
  });
});

describe('ChapaProvider.verifyPayment', () => {
  it('asks Chapa by tx_ref and normalizes the answer', async () => {
    const { chapa, lastCall } = chapaWith(() => verified({}));

    expect(await chapa.verifyPayment(TX_REF)).toEqual({
      kind: 'found',
      txRef: TX_REF,
      status: 'succeeded',
      amountMinor: 45_050,
      currency: 'ETB',
      live: false,
    });
    const [url, init] = lastCall();
    expect(url).toBe(`https://api.chapa.co/v1/transaction/verify/${TX_REF}`);
    expect(init.method).toBe('GET');
  });

  it.each([
    ['success', 'succeeded'],
    ['failed', 'failed'],
    ['pending', 'pending'],
  ])('maps Chapa status %s to %s', async (chapaStatus, status) => {
    const { chapa } = chapaWith(() => verified({ status: chapaStatus }));
    expect(await chapa.verifyPayment(TX_REF)).toMatchObject({ status });
  });

  it('reads the amount whether Chapa sends a string or a number', async () => {
    const { chapa } = chapaWith(() => verified({ amount: '450.50' }));
    expect(await chapa.verifyPayment(TX_REF)).toMatchObject({ amountMinor: 45_050 });
  });

  it.each([
    ['live', 'live'],
    ['missing', undefined],
  ])('reports mode %s as live, so it is refused downstream', async (_case, mode) => {
    const { chapa } = chapaWith(() => verified({ mode }));
    expect(await chapa.verifyPayment(TX_REF)).toMatchObject({ live: true });
  });

  it('reports a 404 as not found', async () => {
    const { chapa } = chapaWith(() =>
      json(404, { message: 'Invalid transaction or Transaction not found' }),
    );
    expect(await chapa.verifyPayment(TX_REF)).toEqual({ kind: 'not_found' });
  });

  it('escapes the tx_ref in the URL', async () => {
    const { chapa, lastCall } = chapaWith(() => json(404, {}));
    await chapa.verifyPayment('../balances');
    expect(lastCall()[0]).toBe('https://api.chapa.co/v1/transaction/verify/..%2Fbalances');
  });

  it.each<[string, () => Response]>([
    ['an unrecognized status', () => verified({ status: 'refunded' })],
    ['a prototype key as status', () => verified({ status: 'constructor' })],
    ['a fraction of a santim', () => verified({ amount: '450.505' })],
    ['a missing amount', () => verified({ amount: undefined })],
    ['a 400', () => json(400, { message: 'Payment not paid yet' })],
    ['a 401', () => json(401, { message: 'Invalid API Key' })],
    ['a 500', () => json(500, {})],
  ])('never guesses: %s is an unknown answer', async (_case, respond) => {
    const { chapa } = chapaWith(respond);
    await expect(chapa.verifyPayment(TX_REF)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('ChapaProvider.parseWebhook', () => {
  const { chapa } = chapaWith(() => json(500, {}));
  const payload = Buffer.from(
    '{"event":"charge.success","tx_ref":"7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f","status":"success","amount":"450.50"}',
  );
  const sign = (secret: string, body: Buffer | string) =>
    createHmac('sha256', secret).update(body).digest('hex');

  it('accepts x-chapa-signature = hex HMAC-SHA256 of the raw body with the webhook secret', () => {
    const parsed = chapa.parseWebhook({
      headers: { 'x-chapa-signature': sign(WEBHOOK_SECRET, payload) },
      rawBody: payload,
    });
    expect(parsed).toEqual({
      eventId: createHash('sha256').update(payload).digest('hex'),
      eventType: 'charge.success',
      txRef: TX_REF,
    });
  });

  it('gives identical deliveries the same event id and different ones different ids', () => {
    const other = Buffer.from(payload.toString().replace('charge.success', 'charge.failed'));
    const idOf = (body: Buffer) =>
      chapa.parseWebhook({
        headers: { 'x-chapa-signature': sign(WEBHOOK_SECRET, body) },
        rawBody: body,
      }).eventId;
    expect(idOf(Buffer.from(payload))).toBe(idOf(payload));
    expect(idOf(other)).not.toBe(idOf(payload));
  });

  it('refuses a signature made with the API secret key instead of the webhook secret', () => {
    expect(() =>
      chapa.parseWebhook({
        headers: { 'x-chapa-signature': sign(SECRET_KEY, payload) },
        rawBody: payload,
      }),
    ).toThrow(InvalidWebhookError);
  });

  it('refuses a body changed after signing, even only its spacing', () => {
    const respaced = Buffer.from(JSON.stringify(JSON.parse(payload.toString()), null, 2));
    expect(() =>
      chapa.parseWebhook({
        headers: { 'x-chapa-signature': sign(WEBHOOK_SECRET, payload) },
        rawBody: respaced,
      }),
    ).toThrow(InvalidWebhookError);
  });

  it('refuses the static Chapa-Signature on its own, which is HMAC(secret, secret)', () => {
    const staticSignature = sign(WEBHOOK_SECRET, WEBHOOK_SECRET);
    expect(() =>
      chapa.parseWebhook({ headers: { 'chapa-signature': staticSignature }, rawBody: payload }),
    ).toThrow(InvalidWebhookError);
  });

  it.each<[string, Record<string, string | string[]>]>([
    ['no signature', {}],
    ['an empty signature', { 'x-chapa-signature': '' }],
    ['a repeated header', { 'x-chapa-signature': [sign(WEBHOOK_SECRET, payload), 'x'] }],
  ])('refuses %s', (_case, headers) => {
    expect(() => chapa.parseWebhook({ headers, rawBody: payload })).toThrow(
      expect.objectContaining({ reason: 'signature' }),
    );
  });

  it.each([
    ['not JSON', 'not json'],
    ['a JSON array', '[1,2]'],
    ['a tx_ref that is not a string', '{"event":"charge.success","tx_ref":42}'],
  ])('refuses a correctly signed body that is %s', (_case, text) => {
    const body = Buffer.from(text);
    expect(() =>
      chapa.parseWebhook({
        headers: { 'x-chapa-signature': sign(WEBHOOK_SECRET, body) },
        rawBody: body,
      }),
    ).toThrow(expect.objectContaining({ reason: 'payload' }));
  });

  it('accepts a signed event about something other than a payment, with no tx_ref', () => {
    const body = Buffer.from('{"event":"payout.success","reference":"abc"}');
    expect(
      chapa.parseWebhook({
        headers: { 'x-chapa-signature': sign(WEBHOOK_SECRET, body) },
        rawBody: body,
      }),
    ).toMatchObject({ eventType: 'payout.success', txRef: null });
  });
});

describe('ChapaProvider.refund', () => {
  const refundInput = { refundId: 'ref-7', txRef: TX_REF, amountMinor: 10_050, reason: 'damaged' };

  it('asks Chapa to refund the amount in birr, with our refund id as its reference', async () => {
    const { chapa, lastCall } = chapaWith(() => json(200, { status: 'success', data: {} }));

    expect(await chapa.refund(refundInput)).toEqual({ kind: 'pending', providerRef: null });
    const [url, init] = lastCall();
    expect(url).toBe(`https://api.chapa.co/v1/refund/${TX_REF}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      amount: '100.50',
      reference: 'ref-7',
      reason: 'damaged',
    });
  });

  it('is final only when Chapa says refunded', async () => {
    const { chapa } = chapaWith(() => json(200, { data: { status: 'refunded' } }));
    expect(await chapa.refund(refundInput)).toMatchObject({ kind: 'succeeded' });
  });

  it('treats a 4xx as a refusal and a 5xx or timeout as unknown', async () => {
    expect(
      await chapaWith(() => json(400, { message: 'Insufficient balance' })).chapa.refund(
        refundInput,
      ),
    ).toEqual({ kind: 'rejected', code: 'chapa_http_400', message: 'Insufficient balance' });
    await expect(chapaWith(() => json(502, {})).chapa.refund(refundInput)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
  });

  it.each([
    ['initiated', 'pending'],
    ['processing', 'pending'],
    ['refunded', 'succeeded'],
    ['reversed', 'failed'],
  ])('verifyRefund maps %s to %s', async (chapaStatus, status) => {
    const { chapa, lastCall } = chapaWith(() =>
      json(200, { data: { status: chapaStatus, amount: '100.50' } }),
    );
    expect(await chapa.verifyRefund('ref-7')).toEqual({
      kind: 'found',
      status,
      amountMinor: 10_050,
    });
    expect(lastCall()[0]).toBe('https://api.chapa.co/v1/refund/ref-7/verify');
  });

  it('verifyRefund: 404 is not found, an unknown status is an unknown answer', async () => {
    expect(await chapaWith(() => json(404, {})).chapa.verifyRefund('ref-7')).toEqual({
      kind: 'not_found',
    });
    await expect(
      chapaWith(() => json(200, { data: { status: 'mystery', amount: '1' } })).chapa.verifyRefund(
        'ref-7',
      ),
    ).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});
