'use server';

import { BirrRailError } from '@birr-rail/sdk';
import { redirect } from 'next/navigation';
import { findBehavior, findProduct } from '@/lib/catalog';
import { type Order, isOrderId } from '@/lib/orders';
import { birrRail, orderStore, shopUrl } from '@/lib/server';

/**
 * Starts paying for an order and returns where to send the customer. The Idempotency-Key is
 * derived from the order, so paying for the same order again (a double click, a retry, the
 * "Pay now" button) reaches the same payment, never a second one.
 */
async function startPayment(order: Order): Promise<string> {
  const store = await orderStore();
  const orderPage = `/orders/${order.id}`;
  let payment;
  try {
    // An order that already has its payment resumes it, as it is now.
    payment =
      order.paymentId !== null
        ? await birrRail().payments.retrieve(order.paymentId)
        : await birrRail().payments.create(
            {
              amount_minor: order.amountMinor,
              merchant_reference: order.id,
              return_url: `${shopUrl()}${orderPage}`,
              metadata: { sandbox_behavior: order.sandboxBehavior, product: order.productId },
            },
            { idempotencyKey: `order-${order.id}` },
          );
  } catch (error) {
    // No answer, or a 5xx: the payment may exist. Say so; trying again is safe.
    if (error instanceof BirrRailError && (error.status === null || error.status >= 500)) {
      const paymentId = error.details?.payment_id;
      await store.markPaymentUnknown(order.id, typeof paymentId === 'string' ? paymentId : null);
      return orderPage;
    }
    throw error;
  }
  await store.recordPayment(payment);
  return payment.status === 'pending' && payment.checkout_url !== null
    ? payment.checkout_url
    : orderPage;
}

/** The Buy button. The form carries a new order id, so a double submit is one order. */
export async function buy(form: FormData): Promise<void> {
  const orderId = form.get('order_id');
  const product = findProduct(form.get('product_id'));
  const behavior = findBehavior(form.get('sandbox_behavior'));
  if (!isOrderId(orderId) || product === undefined || behavior === undefined) {
    redirect('/');
  }
  const order = await (
    await orderStore()
  ).createOrder({
    id: orderId,
    productId: product.id,
    amountMinor: product.amountMinor,
    sandboxBehavior: behavior.id,
  });
  redirect(await startPayment(order));
}

/** "Pay now" on an order still waiting for its payment. */
export async function payNow(form: FormData): Promise<void> {
  const orderId = form.get('order_id');
  const order = isOrderId(orderId) ? await (await orderStore()).find(orderId) : null;
  if (order === null) {
    redirect('/');
  }
  if (order.status !== 'awaiting_payment' && order.status !== 'payment_unknown') {
    redirect(`/orders/${order.id}`);
  }
  redirect(await startPayment(order));
}
