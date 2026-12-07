import { notFound } from 'next/navigation';
import { formatBirr } from '@/lib/birr';
import { findBehavior, findProduct } from '@/lib/catalog';
import { describeDelivery, formatTime } from '@/lib/describe';
import { ORDER_STATUS_LABELS } from '@/lib/order-status';
import { orderStore } from '@/lib/server';
import { payNow } from '../../actions';
import { AutoRefresh } from './auto-refresh';

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const store = await orderStore();
  const order = await store.find(id);
  if (order === null) notFound();
  const deliveries = await store.deliveries(order.id);
  const product = findProduct(order.productId);
  const behavior = findBehavior(order.sandboxBehavior);
  const waiting = order.status === 'awaiting_payment' || order.status === 'payment_unknown';

  return (
    <div className="space-y-6">
      {waiting && <AutoRefresh everyMs={2_000} />}
      <div>
        <p className="text-sm text-slate-500">Order {order.id}</p>
        <h1 className="text-2xl font-semibold">{product?.name ?? order.productId}</h1>
        <p className="text-slate-600">{formatBirr(order.amountMinor)}</p>
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-4">
        <p>
          Status: <strong data-testid="order-status">{ORDER_STATUS_LABELS[order.status]}</strong>
        </p>
        {order.status === 'payment_unknown' && (
          <p className="mt-2 text-sm text-slate-600">
            Birr Rail could not confirm that the payment was created. Paying again is safe: it sends
            the same Idempotency-Key, so there can only ever be one payment for this order.
          </p>
        )}
        {waiting && (
          <form action={payNow} className="mt-3">
            <input type="hidden" name="order_id" value={order.id} />
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-slate-700"
            >
              Pay now
            </button>
          </form>
        )}
        <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">Provider behaviour</dt>
          <dd>{behavior?.label ?? order.sandboxBehavior}</dd>
          <dt className="text-slate-500">What to expect</dt>
          <dd>{behavior?.expect ?? '-'}</dd>
          <dt className="text-slate-500">Birr Rail payment</dt>
          <dd className="font-mono">{order.paymentId ?? 'none yet'}</dd>
        </dl>
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Webhooks from Birr Rail</h2>
        {deliveries.length === 0 ? (
          <p className="text-sm text-slate-600">
            None yet. They arrive within seconds of each status change; this page refreshes itself
            while the order waits.
          </p>
        ) : (
          <table className="w-full border-collapse text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 pr-4 font-normal">Received</th>
                <th className="py-1 pr-4 font-normal">Event</th>
                <th className="py-1 font-normal">What the shop did</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((delivery, index) => (
                <tr key={index} className="border-t border-slate-200 align-top">
                  <td className="py-2 pr-4 whitespace-nowrap">{formatTime(delivery.receivedAt)}</td>
                  <td className="py-2 pr-4">
                    <span className="font-medium">{delivery.eventType}</span>
                    <span className="block font-mono text-xs text-slate-500">
                      {delivery.eventId}
                    </span>
                  </td>
                  <td className="py-2">{describeDelivery(delivery)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
