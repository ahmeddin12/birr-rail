import Link from 'next/link';
import { StatusBadge } from '@/components/badge';
import { EmptyState } from '@/components/notice';
import { Pager } from '@/components/pager';
import { listReconciliationRuns } from '@/lib/console-api';
import { type SearchParams, hrefWith, single } from '@/lib/filters';
import { formatDateTime } from '@/lib/format';

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const cursor = single((await searchParams).cursor);
  const page = await listReconciliationRuns(cursor);

  return (
    <section>
      <h1 className="text-xl font-semibold">Reconciliation</h1>
      <p className="mt-1 text-sm text-slate-600">
        Every hour Birr Rail compares your payments with each provider&apos;s records. Only one
        difference is fixed automatically: pending here but paid at the provider. Everything else is
        flagged for you and left untouched. Counts are for your payments only.
      </p>
      <div className="mt-4">
        {page.data.length === 0 ? (
          <EmptyState>No reconciliation has run yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Started</th>
                  <th className="px-3 py-2 font-medium">Provider</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Payments created between</th>
                  <th className="px-3 py-2 text-right font-medium">Fixed</th>
                  <th className="px-3 py-2 text-right font-medium">Flagged</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {page.data.map((run) => (
                  <tr key={run.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(run.started_at)}
                    </td>
                    <td className="px-3 py-2">{run.provider}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={run.status} />
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap text-slate-600">
                      {formatDateTime(run.window_start)} and {formatDateTime(run.window_end)}
                    </td>
                    <td className="px-3 py-2 text-right">{run.auto_fixed}</td>
                    <td
                      className={`px-3 py-2 text-right ${run.flagged > 0 ? 'font-semibold text-red-700' : ''}`}
                    >
                      {run.flagged}
                    </td>
                    <td className="px-3 py-2">
                      <Link href={`/reconciliation/${run.id}`} className="underline">
                        Items
                      </Link>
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
              : hrefWith('/reconciliation', { cursor: page.next_cursor })
          }
          firstHref={cursor === undefined ? null : '/reconciliation'}
        />
      </div>
    </section>
  );
}
