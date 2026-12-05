import { describe, expect, it } from 'vitest';
import { Payments } from './payments.js';
import { Refunds } from './refunds.js';
import { API_KEY, PAYMENT, type Reply, json, scriptedFetch } from './test-fetch.js';
import { Transport } from './transport.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setup(...replies: Reply[]) {
  const { fetch, sent } = scriptedFetch(...replies);
  const transport = new Transport({
    apiKey: API_KEY,
    baseUrl: new URL('https://api.test'),
    timeoutMs: 1_000,
    maxRetries: 2,
    fetch,
    sleep: () => Promise.resolve(),
    random: () => 0,
  });
  return { payments: new Payments(transport), refunds: new Refunds(transport), sent };
}

describe('payments.create', () => {
  it('posts the payment with a fresh Idempotency-Key per call', async () => {
    const { payments, sent } = setup(json(201, PAYMENT), json(201, PAYMENT));
    await payments.create({ amount_minor: 45_050, merchant_reference: 'order-1042' });
    await payments.create({ amount_minor: 45_050, merchant_reference: 'order-1042' });

    const [first, second] = sent;
    expect(first).toMatchObject({
      url: 'https://api.test/v1/payments',
      method: 'POST',
      body: '{"amount_minor":45050,"merchant_reference":"order-1042"}',
    });
    expect(first?.headers['Idempotency-Key']).toMatch(UUID);
    expect(second?.headers['Idempotency-Key']).toMatch(UUID);
    expect(second?.headers['Idempotency-Key']).not.toBe(first?.headers['Idempotency-Key']);
  });

  it('reuses its generated key when it retries, so the retry cannot create a second payment', async () => {
    const { payments, sent } = setup(new TypeError('fetch failed'), json(201, PAYMENT));
    await expect(payments.create({ amount_minor: 45_050 })).resolves.toEqual(PAYMENT);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.headers['Idempotency-Key']).toBe(sent[0]?.headers['Idempotency-Key']);
  });

  it('uses the caller’s own key when given one', async () => {
    const { payments, sent } = setup(json(201, PAYMENT));
    await payments.create({ amount_minor: 45_050 }, { idempotencyKey: 'order-1042' });
    expect(sent[0]?.headers['Idempotency-Key']).toBe('order-1042');
  });
});

describe('payments.retrieve', () => {
  it('gets the payment, with its id kept to one path segment', async () => {
    const { payments, sent } = setup(json(200, PAYMENT), json(200, PAYMENT));
    await payments.retrieve(PAYMENT.id);
    await payments.retrieve('../merchant');
    expect(sent.map((request) => [request.method, request.url])).toEqual([
      ['GET', `https://api.test/v1/payments/${PAYMENT.id}`],
      ['GET', 'https://api.test/v1/payments/..%2Fmerchant'],
    ]);
    expect(sent[0]?.headers).not.toHaveProperty('Idempotency-Key');
  });

  it('refuses an empty id before sending anything', () => {
    const { payments, sent } = setup();
    expect(() => payments.retrieve('')).toThrow(TypeError);
    expect(sent).toHaveLength(0);
  });
});

describe('payments.list', () => {
  it('sends the filters, with dates as ISO times', async () => {
    const page = { object: 'list', data: [PAYMENT], has_more: false, next_cursor: null };
    const { payments, sent } = setup(json(200, page));
    await expect(
      payments.list({
        limit: 50,
        status: 'failed',
        created_from: new Date('2026-12-01T00:00:00+03:00'),
        created_to: '2026-12-02T00:00:00+03:00',
      }),
    ).resolves.toEqual(page);
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe('/v1/payments');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '50',
      status: 'failed',
      created_from: '2026-11-30T21:00:00.000Z',
      created_to: '2026-12-02T00:00:00+03:00',
    });
  });

  it('sends no query at all without filters', async () => {
    const { payments, sent } = setup(
      json(200, { object: 'list', data: [], has_more: false, next_cursor: null }),
    );
    await payments.list();
    expect(sent[0]?.url).toBe('https://api.test/v1/payments');
  });
});

describe('refunds.create', () => {
  it('posts to the payment’s refunds, with the payment id in the path and not in the body', async () => {
    const { refunds, sent } = setup(json(201, { object: 'refund' }));
    await refunds.create({ payment_id: PAYMENT.id, amount_minor: 1_000, reason: 'Damaged' });
    expect(sent[0]).toMatchObject({
      url: `https://api.test/v1/payments/${PAYMENT.id}/refunds`,
      method: 'POST',
      body: '{"amount_minor":1000,"reason":"Damaged"}',
    });
    expect(sent[0]?.headers['Idempotency-Key']).toMatch(UUID);
  });

  it('uses the caller’s own key when given one', async () => {
    const { refunds, sent } = setup(json(201, { object: 'refund' }));
    await refunds.create({ payment_id: PAYMENT.id }, { idempotencyKey: 'refund-1042-1' });
    expect(sent[0]?.headers['Idempotency-Key']).toBe('refund-1042-1');
    expect(sent[0]?.body).toBe('{}');
  });
});
