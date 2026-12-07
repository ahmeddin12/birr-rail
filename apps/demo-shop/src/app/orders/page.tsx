import Link from 'next/link';
import { connection } from 'next/server';
import { formatBirr } from '@/lib/birr';
import { findBehavior, findProduct } from '@/lib/catalog';
import { formatTime } from '@/lib/describe';
import { ORDER_STATUS_LABELS } from '@/lib/order-status';
import { orderStore } from '@/lib/server';

export default async function OrdersPage() {
  await connection(); // per request: orders change, and the build has no database
  const orders = await (await orderStore()).recent(20);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Recent orders</h1>
      {orders.length === 0 ? (
        <p className="text-slate-600">
          No orders yet.{' '}
          <Link href="/" className="underline">
            Buy something
          </Link>
          .
        </p>
      ) : (
        <table className="w-full border-collapse text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-1 pr-4 font-normal">Placed</th>
              <th className="py-1 pr-4 font-normal">Product</th>
              <th className="py-1 pr-4 font-normal">Provider behaviour</th>
              <th className="py-1 pr-4 font-normal">Amount</th>
              <th className="py-1 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.id} className="border-t border-slate-200">
                <td className="py-2 pr-4 whitespace-nowrap">
                  <Link href={`/orders/${order.id}`} className="underline">
                    {formatTime(order.createdAt)}
                  </Link>
                </td>
                <td className="py-2 pr-4">
                  {findProduct(order.productId)?.name ?? order.productId}
                </td>
                <td className="py-2 pr-4">
                  {findBehavior(order.sandboxBehavior)?.label ?? order.sandboxBehavior}
                </td>
                <td className="py-2 pr-4 whitespace-nowrap">{formatBirr(order.amountMinor)}</td>
                <td className="py-2">{ORDER_STATUS_LABELS[order.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
