import Link from 'next/link';

export default function OrderNotFound() {
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">No such order</h1>
      <p className="text-slate-600">
        <Link href="/orders" className="underline">
          See recent orders
        </Link>
      </p>
    </div>
  );
}
