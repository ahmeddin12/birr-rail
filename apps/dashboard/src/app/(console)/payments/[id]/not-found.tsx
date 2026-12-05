import Link from 'next/link';

export default function PaymentNotFound() {
  return (
    <section className="text-sm">
      <h1 className="text-xl font-semibold">No such payment</h1>
      <p className="mt-2 text-slate-600">
        There is no payment with this id among yours. Check the id, or find the payment by your
        reference.
      </p>
      <Link href="/payments" className="mt-4 inline-block underline">
        ← Payments
      </Link>
    </section>
  );
}
