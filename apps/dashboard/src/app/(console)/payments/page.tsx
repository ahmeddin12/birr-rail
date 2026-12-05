import Link from 'next/link';
import { StatusBadge } from '@/components/badge';
import { EmptyState, Notice } from '@/components/notice';
import { Pager } from '@/components/pager';
import { PAYMENT_STATUSES } from '@/lib/api-types';
import { listPayments } from '@/lib/console-api';
import { type SearchParams, hrefWith, readPaymentSearch, toPaymentQuery } from '@/lib/filters';
import { formatAmount, formatDateTime, shortId } from '@/lib/format';
import { maskContact } from '@/lib/mask';

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const { search, problems } = readPaymentSearch(await searchParams);
  const page = await listPayments(toPaymentQuery(search));
  const filters = {
    status: search.status,
    from: search.from,
    to: search.to,
    reference: search.reference,
  };
  const filtered = Object.values(filters).some((value) => value !== undefined);

  return (
    <section>
      <h1 className="text-xl font-semibold">Payments</h1>

      <form method="get" className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col">
          <span className="text-slate-600">Status</span>
          <select
            name="status"
            defaultValue={search.status ?? ''}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5"
          >
            <option value="">Any</option>
            {PAYMENT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col">
          <span className="text-slate-600">From (EAT)</span>
          <input
            type="date"
            name="from"
            defaultValue={search.from}
            className="rounded-md border border-slate-300 px-2 py-1"
          />
        </label>
        <label className="flex flex-col">
          <span className="text-slate-600">To (EAT)</span>
          <input
            type="date"
            name="to"
            defaultValue={search.to}
            className="rounded-md border border-slate-300 px-2 py-1"
          />
        </label>
        <label className="flex flex-col">
          <span className="text-slate-600">Your reference (exact)</span>
          <input
            type="search"
            name="reference"
            defaultValue={search.reference}
            placeholder="order-1042"
            className="rounded-md border border-slate-300 px-2 py-1"
          />
        </label>
        <button type="submit" className="rounded-md bg-slate-900 px-3 py-1.5 text-white">
          Filter
        </button>
        {filtered ? (
          <Link href="/payments" className="py-1.5 text-slate-600 underline">
            Clear
          </Link>
        ) : null}
      </form>

      <div className="mt-4">
        {problems.map((problem) => (
          <Notice key={problem} kind="error">
            {problem}
          </Notice>
        ))}
        {page.data.length === 0 ? (
          <EmptyState>
            {filtered ? 'No payments match these filters.' : 'No payments yet.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Created</th>
                  <th className="px-3 py-2 font-medium">Payment</th>
                  <th className="px-3 py-2 font-medium">Your reference</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Provider</th>
                </tr>
              </thead>
              <tbody>
                {page.data.map((payment) => (
                  <tr key={payment.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(payment.created_at)}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      <Link
                        href={`/payments/${payment.id}`}
                        title={payment.id}
                        className="text-slate-900 underline"
                      >
                        {shortId(payment.id)}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      {payment.merchant_reference === null
                        ? '—'
                        : maskContact(payment.merchant_reference)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                      {formatAmount(payment.amount_minor)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={payment.status} />
                    </td>
                    <td className="px-3 py-2">{payment.provider}</td>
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
              : hrefWith('/payments', { ...filters, cursor: page.next_cursor })
          }
          firstHref={search.cursor === undefined ? null : hrefWith('/payments', filters)}
        />
      </div>
    </section>
  );
}
