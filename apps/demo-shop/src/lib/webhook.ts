import { type Payment, type WebhookEvent, WebhookSignatureError } from '@birr-rail/sdk';
import { type DeliveryOutcome, type OrderStore, eventPayment } from './orders';

export interface WebhookDeps {
  /** constructEvent with the shop's secret: throws WebhookSignatureError unless genuine and fresh. */
  verify: (rawBody: Uint8Array, signature: string | null) => WebhookEvent;
  /** The payment as Birr Rail has it now. */
  retrievePayment: (id: string) => Promise<Payment>;
  store: Pick<OrderStore, 'wasHandled' | 'recordDelivery'>;
}

export type WebhookResult =
  { status: 200; outcome: DeliveryOutcome } | { status: 400; outcome: 'refused' };

/**
 * One delivery to the shop's webhook endpoint. Refuses anything not genuine (400). For a payment
 * event it reads the payment as it is now, since the event's copy may be older than what the
 * shop already knows, then records the event at most once. Anything that fails on the way
 * throws, which answers 500: Birr Rail delivers the event again later.
 */
export async function receiveWebhook(
  rawBody: Uint8Array,
  signature: string | null,
  deps: WebhookDeps,
): Promise<WebhookResult> {
  let event: WebhookEvent;
  try {
    event = deps.verify(rawBody, signature);
  } catch (error) {
    if (error instanceof WebhookSignatureError) return { status: 400, outcome: 'refused' };
    throw error;
  }

  const described = eventPayment(event);
  // Read before recordDelivery's transaction, never inside it: no transaction stays open while
  // waiting on the network. An event already handled needs no read.
  const payment =
    described !== null && !(await deps.store.wasHandled(event.id))
      ? await deps.retrievePayment(described.id)
      : null;
  return { status: 200, outcome: await deps.store.recordDelivery(event, payment) };
}
