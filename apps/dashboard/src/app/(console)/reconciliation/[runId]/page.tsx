import Link from 'next/link';
import { notFound } from 'next/navigation';
import { StatusBadge } from '@/components/badge';
import { EmptyState } from '@/components/notice';
import { Pager } from '@/components/pager';
import { listReconciliationItems } from '@/lib/console-api';
import { explainReconciliationKind } from '@/lib/explain';
import { type SearchParams, hrefWith, single } from '@/lib/filters';
import { formatAmount, formatDateTime, shortId } from '@/lib/format';

export default async function ReconciliationRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { runId } = await params;
  const cursor = single((await searchParams).cursor);
  const page = await listReconciliationItems(runId, cursor);
  if (page === null) notFound();

  return (
    <section>
      <Link href="/reconciliation" className="text-sm text-slate-600 underline">
        ← Reconciliation
      </Link>
      <h1 className="mt-2 text-xl font-semibold">Differences found</h1>
      <p className="mt-1 font-mono text-xs text-slate-500">Run {runId}</p>
      <div className="mt-4">
        {page.data.length === 0 ? (
          <EmptyState>None of your payments differed from the provider in this run.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">What differs</th>
                  <th className="px-3 py-2 font-medium">Resolution</th>
                  <th className="px-3 py-2 font-medium">Payment</th>
                  <th className="px-3 py-2 font-medium">Here</th>
                  <th className="px-3 py-2 font-medium">At the provider</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 font-medium">Found</th>
                </tr>
              </thead>
              <tbody>
                {page.data.map((item) => (
                  <tr key={item.id} className="border-b border-slate-100 align-top last:border-0">
                    <td className="px-3 py-2">{explainReconciliationKind(item.kind)}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={item.resolution} />
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {item.payment_id === null ? (
                        '—'
                      ) : (
                        <Link
                          href={`/payments/${item.payment_id}`}
                          title={item.payment_id}
                          className="underline"
                        >
                          {shortId(item.payment_id)}
                        </Link>
                      )}
                    </td>
                    <td className="px-3 py-2">{item.local_status ?? '—'}</td>
                    <td className="px-3 py-2">{item.provider_status ?? '—'}</td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                      {item.local_amount_minor === null
                        ? '—'
                        : formatAmount(item.local_amount_minor)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(item.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          nextHref={
            page.next_cursor === null
              ? null
              : hrefWith(`/reconciliation/${runId}`, { cursor: page.next_cursor })
          }
          firstHref={cursor === undefined ? null : `/reconciliation/${runId}`}
        />
      </div>
    </section>
  );
}
