import type { Payment, PaymentStatus, WebhookEvent } from '@birr-rail/sdk';
import type pg from 'pg';
import { type OrderStatus, isNewer, orderStatusFor } from './order-status';

// The shop's own records, in its own database: what a merchant keeps, apart from Birr Rail.

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY,
    product_id text NOT NULL,
    amount_minor integer NOT NULL CHECK (amount_minor > 0),
    sandbox_behavior text NOT NULL,
    status text NOT NULL,
    payment_id uuid UNIQUE,
    payment_status text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  -- One row per Birr Rail event the shop has acted on: the unique key is what makes a
  -- redelivered event a no-op.
  CREATE TABLE IF NOT EXISTS handled_events (
    event_id text PRIMARY KEY,
    handled_at timestamptz NOT NULL DEFAULT now()
  );
  -- Every delivery, duplicates included, so the order page can show what arrived.
  CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id bigserial PRIMARY KEY,
    event_id text NOT NULL,
    event_type text NOT NULL,
    order_id uuid REFERENCES orders (id),
    outcome text NOT NULL,
    payment_status text,
    received_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS webhook_deliveries_order_idx ON webhook_deliveries (order_id, id);
`;

export interface NewOrder {
  id: string;
  productId: string;
  amountMinor: number;
  sandboxBehavior: string;
}

export interface Order extends NewOrder {
  status: OrderStatus;
  paymentId: string | null;
  paymentStatus: PaymentStatus | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * What a delivery did: applied a newer payment status; found the order already up to date (an
 * older or repeated status); was a redelivery of an event already handled; named no order of
 * this shop; or was not about a payment.
 */
export type DeliveryOutcome = 'applied' | 'up_to_date' | 'duplicate' | 'unknown_order' | 'ignored';

export interface Delivery {
  eventId: string;
  eventType: string;
  outcome: DeliveryOutcome;
  paymentStatus: PaymentStatus | null;
  receivedAt: Date;
}

interface OrderRow {
  id: string;
  product_id: string;
  amount_minor: number;
  sandbox_behavior: string;
  status: OrderStatus;
  payment_id: string | null;
  payment_status: PaymentStatus | null;
  created_at: Date;
  updated_at: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isOrderId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

const toOrder = (row: OrderRow): Order => ({
  id: row.id,
  productId: row.product_id,
  amountMinor: row.amount_minor,
  sandboxBehavior: row.sandbox_behavior,
  status: row.status,
  paymentId: row.payment_id,
  paymentStatus: row.payment_status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The payment an event is about, if it is about one. */
export function eventPayment(event: WebhookEvent): Payment | null {
  return event.data.object.object === 'payment' ? event.data.object : null;
}

export class OrderStore {
  constructor(private readonly pool: pg.Pool) {}

  /** Creates the order, or returns the existing one with this id: a double submit is one order. */
  async createOrder(order: NewOrder): Promise<Order> {
    await this.pool.query(
      `INSERT INTO orders (id, product_id, amount_minor, sandbox_behavior, status)
       VALUES ($1, $2, $3, $4, 'awaiting_payment')
       ON CONFLICT (id) DO NOTHING`,
      [order.id, order.productId, order.amountMinor, order.sandboxBehavior],
    );
    const created = await this.find(order.id);
    if (created === null) throw new Error(`Order ${order.id} vanished after it was created`);
    return created;
  }

  async find(id: string): Promise<Order | null> {
    if (!isOrderId(id)) return null;
    const { rows } = await this.pool.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const [row] = rows;
    return row === undefined ? null : toOrder(row);
  }

  async recent(limit = 20): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      'SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT $1',
      [limit],
    );
    return rows.map(toOrder);
  }

  async deliveries(orderId: string): Promise<Delivery[]> {
    const { rows } = await this.pool.query<{
      event_id: string;
      event_type: string;
      outcome: DeliveryOutcome;
      payment_status: PaymentStatus | null;
      received_at: Date;
    }>(
      `SELECT event_id, event_type, outcome, payment_status, received_at
       FROM webhook_deliveries WHERE order_id = $1 ORDER BY id`,
      [orderId],
    );
    return rows.map((row) => ({
      eventId: row.event_id,
      eventType: row.event_type,
      outcome: row.outcome,
      paymentStatus: row.payment_status,
      receivedAt: row.received_at,
    }));
  }

  /** Records a payment as Birr Rail returned it, if it moves its order on. */
  recordPayment(payment: Payment): Promise<DeliveryOutcome> {
    return this.transaction((client) => this.applyPayment(client, payment));
  }

  /**
   * Creating the payment failed without a clear answer: it may exist. Only for an order that has
   * heard nothing about its payment yet.
   */
  async markPaymentUnknown(orderId: string, paymentId: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE orders
       SET status = 'payment_unknown', payment_id = COALESCE(payment_id, $2), updated_at = now()
       WHERE id = $1 AND payment_status IS NULL`,
      [orderId, paymentId],
    );
  }

  async wasHandled(eventId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('SELECT 1 FROM handled_events WHERE event_id = $1', [
      eventId,
    ]);
    return rowCount === 1;
  }

  /**
   * Acts on one delivered event, at most once per event id, and logs the delivery. `payment` is
   * the event's payment as Birr Rail returned it just before: read before this transaction, so
   * no transaction stays open across a network call. Null when not read (not a payment event,
   * or already handled).
   */
  recordDelivery(event: WebhookEvent, payment: Payment | null): Promise<DeliveryOutcome> {
    return this.transaction(async (client) => {
      // Concurrent deliveries of one event queue on this key; all but the first find it taken.
      const claimed = await client.query(
        'INSERT INTO handled_events (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING',
        [event.id],
      );
      let outcome: DeliveryOutcome;
      if (claimed.rowCount === 0) outcome = 'duplicate';
      else if (payment === null) outcome = 'ignored';
      else outcome = await this.applyPayment(client, payment);

      await client.query(
        `INSERT INTO webhook_deliveries (event_id, event_type, order_id, outcome, payment_status)
         VALUES ($1, $2, (SELECT id FROM orders WHERE id::text = $3), $4, $5)`,
        [
          event.id,
          event.type,
          eventPayment(event)?.merchant_reference ?? null,
          outcome,
          payment?.status ?? null,
        ],
      );
      return outcome;
    });
  }

  /** Inside a transaction: the order row is locked, so two deliveries apply one at a time. */
  private async applyPayment(client: pg.PoolClient, payment: Payment): Promise<DeliveryOutcome> {
    // The shop sends its order id as merchant_reference.
    const orderId = payment.merchant_reference;
    if (!isOrderId(orderId)) return 'unknown_order';
    const { rows } = await client.query<Pick<OrderRow, 'payment_id' | 'payment_status'>>(
      'SELECT payment_id, payment_status FROM orders WHERE id = $1 FOR UPDATE',
      [orderId],
    );
    const [order] = rows;
    // A payment with this order's reference that the order did not create is not its payment.
    if (order === undefined || (order.payment_id !== null && order.payment_id !== payment.id)) {
      return 'unknown_order';
    }
    if (!isNewer(payment.status, order.payment_status)) return 'up_to_date';

    await client.query(
      `UPDATE orders
       SET payment_id = $2, payment_status = $3, status = $4, updated_at = now()
       WHERE id = $1`,
      [orderId, payment.id, payment.status, orderStatusFor(payment.status)],
    );
    return 'applied';
  }

  private async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
