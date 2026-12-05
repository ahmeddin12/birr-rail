import { getMerchant } from '@/lib/console-api';

export default async function HomePage() {
  const merchant = await getMerchant();
  return (
    <section>
      <h1 className="text-xl font-semibold">{merchant.name}</h1>
      <p className="mt-2 text-sm text-slate-600">Merchant id {merchant.id}</p>
    </section>
  );
}
