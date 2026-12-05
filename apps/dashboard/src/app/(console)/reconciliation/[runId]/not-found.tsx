import Link from 'next/link';

export default function RunNotFound() {
  return (
    <section className="text-sm">
      <h1 className="text-xl font-semibold">No such reconciliation run</h1>
      <Link href="/reconciliation" className="mt-4 inline-block underline">
        ← Reconciliation
      </Link>
    </section>
  );
}
