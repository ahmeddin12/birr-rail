import { randomUUID } from 'node:crypto';
import { connection } from 'next/server';
import { formatBirr } from '@/lib/birr';
import { BEHAVIORS, PRODUCTS } from '@/lib/catalog';
import { buy } from './actions';

export default async function ShopPage() {
  // Rendered per request: each page view carries its own new order id.
  await connection();
  const orderId = randomUUID();

  return (
    <form action={buy} className="space-y-8">
      <input type="hidden" name="order_id" value={orderId} />
      <div>
        <h1 className="text-2xl font-semibold">Buy something that does not exist</h1>
        <p className="mt-1 text-slate-600">
          Pick a product and how the payment provider should behave, then pay on the Sandbox
          checkout page. The order page shows what Birr Rail told the shop, and what the shop did.
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">Product</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {PRODUCTS.map((product, index) => (
            <label
              key={product.id}
              className="flex cursor-pointer flex-col gap-1 rounded-lg border border-slate-200 bg-white p-4 has-[:checked]:border-slate-900 has-[:checked]:ring-1 has-[:checked]:ring-slate-900"
            >
              <span className="flex items-center gap-2 font-medium">
                <input
                  type="radio"
                  name="product_id"
                  value={product.id}
                  defaultChecked={index === 0}
                />
                {product.name}
              </span>
              <span className="text-sm text-slate-600">{product.description}</span>
              <span className="mt-auto pt-2 font-semibold">{formatBirr(product.amountMinor)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="mb-2 font-medium">How the payment provider behaves</legend>
        {BEHAVIORS.map((behavior, index) => (
          <label
            key={behavior.id}
            className="flex cursor-pointer gap-3 rounded-lg border border-slate-200 bg-white p-3 has-[:checked]:border-slate-900"
          >
            <input
              type="radio"
              name="sandbox_behavior"
              value={behavior.id}
              defaultChecked={index === 0}
              className="mt-1"
            />
            <span>
              <span className="font-medium">{behavior.label}</span>
              <span className="block text-sm text-slate-600">{behavior.expect}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <button
        type="submit"
        className="rounded-md bg-slate-900 px-5 py-2 font-medium text-white hover:bg-slate-700"
      >
        Buy
      </button>
    </form>
  );
}
