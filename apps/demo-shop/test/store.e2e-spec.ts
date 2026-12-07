import { randomUUID } from 'node:crypto';
import {
  type Payment,
  type WebhookEvent,
  constructEvent,
  generateTestHeader,
} from '@birr-rail/sdk';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DeliveryOutcome, type Order, OrderStore } from '../src/lib/orders';
import { type WebhookDeps, receiveWebhook } from '../src/lib/webhook';

const SECRET = 'shop-test-webhook-secret';
const rounds = Array.from({ length: 20 }, (_, index) => index + 1);

let pool: pg.Pool;
let store: OrderStore;

beforeAll(() => {
  pool = new pg.Pool({ connectionString: process.env.DEMO_SHOP_TEST_DATABASE_URL, max: 25 });
  store = new OrderStore(pool);
});

afterAll(async () => {
  await pool.end();
});

const newOrder = (id = randomUUID()) =>
  store.createOrder({
    id,
    productId: 'coffee-500g',
    amountMinor: 45_050,
    sandboxBehavior: 'succeed',
  });

const paymentFor = (order: Order, status: Payment['status'], id = randomUUID()): Payment => ({
  id,
  object: 'payment',
  status,
  amount_minor: order.amountMinor,
  currency: 'ETB',
  provider: 'sandbox',
  provider_ref: null,
  merchant_reference: order.id,
  checkout_url: null,
  return_url: null,
  metadata: {},
  expires_at: null,
  created_at: '2026-12-05T09:00:00.000Z',
  updated_at: '2026-12-05T09:00:00.000Z',
});

/** A signed delivery of an event about this payment, as Birr Rail would send it. */
function delivery(payment: Payment, eventId = `evt_${randomUUID()}`) {
  const body = JSON.stringify({
    id: eventId,
    object: 'event',
    type: `payment.${payment.status}`,
    created_at: payment.updated_at,
    data: { object: payment },
  });
  return { body: new TextEncoder().encode(body), signature: generateTestHeader(body, SECRET) };
}

/** The webhook handler with real verification and the real store; Birr Rail's answer is given. */
const deps = (current: Payment): WebhookDeps => ({
  verify: (body, signature) => constructEvent(body, signature, SECRET),
  retrievePayment: () => Promise.resolve(current),
  store,
});

const statusOf = async (order: Order) => (await store.find(order.id))?.status;

const count = (outcomes: string[]) =>
  outcomes.reduce<Record<string, number>>((tally, outcome) => {
    tally[outcome] = (tally[outcome] ?? 0) + 1;
    return tally;
  }, {});

describe('the shop’s orders', () => {
  it('a double submit of the Buy form is one order', async () => {
    const id = randomUUID();
    const orders = await Promise.all(Array.from({ length: 5 }, () => newOrder(id)));
    expect(new Set(orders.map((order) => order.id))).toEqual(new Set([id]));
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM orders WHERE id = $1', [id]);
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('records the payment Birr Rail returned, and only moves forward', async () => {
    const order = await newOrder();
    const pending = paymentFor(order, 'pending');
    expect(await store.recordPayment(pending)).toBe('applied');
    expect(await store.find(order.id)).toMatchObject({
      status: 'awaiting_payment',
      paymentId: pending.id,
      paymentStatus: 'pending',
    });

    expect(await store.recordPayment({ ...pending, status: 'succeeded' })).toBe('applied');
    // A replayed create answer still says pending: old news.
    expect(await store.recordPayment(pending)).toBe('up_to_date');
    expect(await statusOf(order)).toBe('paid');
  });

  it('keeps "payment unknown" from hiding a payment the order already knows', async () => {
    const order = await newOrder();
    await store.recordPayment(paymentFor(order, 'pending'));
    await store.markPaymentUnknown(order.id, null);
    expect(await statusOf(order)).toBe('awaiting_payment');

    const unsure = await newOrder();
    await store.markPaymentUnknown(unsure.id, null);
    expect(await statusOf(unsure)).toBe('payment_unknown');
    await store.recordPayment(paymentFor(unsure, 'failed'));
    expect(await statusOf(unsure)).toBe('payment_failed');
  });
});

describe('webhooks to the shop', () => {
  it.each(rounds)('round %i: one event delivered 20 times at once is acted on once', async () => {
    const order = await newOrder();
    const paid = paymentFor(order, 'succeeded');
    const { body, signature } = delivery(paid);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => receiveWebhook(body, signature, deps(paid))),
    );

    expect(results.every((result) => result.status === 200)).toBe(true);
    expect(count(results.map((result) => result.outcome))).toEqual({
      applied: 1,
      duplicate: 19,
    });
    expect(await statusOf(order)).toBe('paid');
    expect(await store.deliveries(order.id)).toHaveLength(20);
  });

  it.each(rounds)(
    'round %i: a late, older event and a newer one, at once, leave the order at the newer status',
    async () => {
      const order = await newOrder();
      const pending = paymentFor(order, 'pending');
      const paid = { ...pending, status: 'succeeded' as const };
      const older = delivery(pending);
      const newer = delivery(paid);

      // The older event's handler read the payment before it was paid; the newer one after.
      const outcomes = await Promise.all([
        receiveWebhook(older.body, older.signature, deps(pending)),
        receiveWebhook(newer.body, newer.signature, deps(paid)),
      ]);

      expect(await statusOf(order)).toBe('paid');
      // Whichever goes first: pending then succeeded both apply; the other way round, pending
      // finds the order already further on and changes nothing.
      expect(['applied,applied', 'applied,up_to_date']).toContain(
        outcomes
          .map((result) => result.outcome)
          .toSorted()
          .join(','),
      );
    },
  );

  it('changes nothing for a delivery that is not genuine', async () => {
    const order = await newOrder();
    const paid = paymentFor(order, 'succeeded');
    const { body } = delivery(paid);
    const forged = generateTestHeader(new TextDecoder().decode(body), 'another-secret');

    await expect(receiveWebhook(body, forged, deps(paid))).resolves.toEqual({
      status: 400,
      outcome: 'refused',
    });
    expect(await statusOf(order)).toBe('awaiting_payment');
    expect(await store.deliveries(order.id)).toEqual([]);
  });

  it('ignores payments that are not an order’s own', async () => {
    const order = await newOrder();
    const own = paymentFor(order, 'pending');
    await store.recordPayment(own);
    const intruder = paymentFor(order, 'succeeded'); // same reference, another payment
    const elsewhere = { ...paymentFor(order, 'succeeded'), merchant_reference: randomUUID() };
    const notAnOrder = { ...paymentFor(order, 'succeeded'), merchant_reference: 'order-1042' };

    const outcomes: DeliveryOutcome[] = [];
    for (const payment of [intruder, elsewhere, notAnOrder]) {
      const { body, signature } = delivery(payment);
      const result = await receiveWebhook(body, signature, deps(payment));
      outcomes.push(result.outcome as DeliveryOutcome);
    }

    expect(outcomes).toEqual(['unknown_order', 'unknown_order', 'unknown_order']);
    expect(await statusOf(order)).toBe('awaiting_payment');
  });

  it('logs an event that is not about a payment without acting on it', async () => {
    const event: WebhookEvent = {
      id: `evt_${randomUUID()}`,
      object: 'event',
      type: 'webhook.test',
      created_at: new Date().toISOString(),
      data: { object: { object: 'webhook_test', message: 'hello' } },
    };
    const body = JSON.stringify(event);
    const result = await receiveWebhook(
      new TextEncoder().encode(body),
      generateTestHeader(body, SECRET),
      { ...deps(paymentFor(await newOrder(), 'pending')) },
    );
    expect(result).toEqual({ status: 200, outcome: 'ignored' });
  });
});
