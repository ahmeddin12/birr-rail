'use client';

import Link from 'next/link';

/** Anything that failed on the server, such as Birr Rail not answering a request to pay. */
export default function ShopError({ error }: { error: Error & { digest?: string } }) {
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-slate-600">
        The shop could not finish that. Your order, if one was made, is kept: you can find it under{' '}
        <Link href="/orders" className="underline">
          Orders
        </Link>
        .
      </p>
      {error.digest !== undefined && (
        <p className="font-mono text-xs text-slate-500">Reference: {error.digest}</p>
      )}
    </div>
  );
}
