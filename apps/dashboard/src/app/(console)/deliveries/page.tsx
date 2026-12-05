import Link from 'next/link';
import { StatusBadge } from '@/components/badge';
import { EmptyState, Notice } from '@/components/notice';
import { Pager } from '@/components/pager';
import { RetryButton } from '@/components/retry-button';
import { listWebhookEvents } from '@/lib/console-api';
import { type SearchParams, hrefWith, single } from '@/lib/filters';
import { formatDateTime, shortId } from '@/lib/format';
import { describeDelivery } from '@/lib/timeline';

const VIEWS = [
  { value: 'failing', label: 'Failing', help: 'Dead, never sent, or retrying after a failure.' },
  { value: 'dead', label: 'Dead', help: 'Gave up after every attempt. Retry once fixed.' },
  {
    value: 'no_endpoint',
    label: 'No endpoint',
    help: 'No webhook URL was set when they were due.',
  },
  { value: 'pending', label: 'Queued', help: 'Waiting for their next attempt.' },
  { value: 'delivered', label: 'Delivered', help: 'Your endpoint answered 2xx.' },
  { value: 'all', label: 'All', help: 'Every event, newest first.' },
] as const;

export default async function DeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const query = await searchParams;
  const view = VIEWS.find((item) => item.value === single(query.status)) ?? VIEWS[0];
  const cursor = single(query.cursor);
  const page = await listWebhookEvents({
    status: view.value === 'all' ? undefined : view.value,
    cursor,
  });
  const returnTo = hrefWith('/deliveries', { status: view.value, cursor });
  const retried = single(query.retried);
  const retryError = single(query.retry_error);

  return (
    <section>
      <h1 className="text-xl font-semibold">Webhook deliveries</h1>
      <p className="mt-1 text-sm text-slate-600">
        Events Birr Rail sends to your webhook endpoint. Each is retried with growing delays; after
        the last attempt it is dead until you retry it here.
      </p>

      <nav className="mt-4 flex flex-wrap gap-2 text-sm" aria-label="Delivery status">
        {VIEWS.map((item) => (
          <Link
            key={item.value}
            href={hrefWith('/deliveries', { status: item.value })}
            aria-current={item.value === view.value ? 'page' : undefined}
            className={
              item.value === view.value
                ? 'rounded-md bg-slate-900 px-3 py-1 text-white'
                : 'rounded-md border border-slate-300 bg-white px-3 py-1 text-slate-700'
            }
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <p className="mt-2 text-xs text-slate-500">{view.help}</p>

      <div className="mt-4">
        {retried === undefined ? null : (
          <Notice kind="success">
            Event {retried} is queued for delivery again. It leaves this list while it waits.
          </Notice>
        )}
        {retryError === undefined ? null : (
          <Notice kind="error">The event could not be retried ({retryError}).</Notice>
        )}
        {page.data.length === 0 ? (
          <EmptyState>
            {view.value === 'failing'
              ? 'Nothing is failing. Every event so far was delivered or is on its way.'
              : 'No events here.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Created</th>
                  <th className="px-3 py-2 font-medium">Event</th>
                  <th className="px-3 py-2 font-medium">Payment</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">What happened</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {page.data.map((event) => (
                  <tr key={event.id} className="border-b border-slate-100 align-top last:border-0">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(event.created_at)}
                    </td>
                    <td className="px-3 py-2">
                      <div>{event.type}</div>
                      <div className="font-mono text-xs text-slate-500" title={event.id}>
                        {shortId(event.id)}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {event.payment_id === null ? (
                        '—'
                      ) : (
                        <Link
                          href={`/payments/${event.payment_id}`}
                          title={event.payment_id}
                          className="underline"
                        >
                          {shortId(event.payment_id)}
                        </Link>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={event.status} />
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      {describeDelivery(event).detail}
                      {event.next_attempt_at === null || event.attempts === 0 ? null : (
                        <div className="text-xs text-slate-500">
                          Next attempt {formatDateTime(event.next_attempt_at)}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <RetryButton eventId={event.id} status={event.status} returnTo={returnTo} />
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
              : hrefWith('/deliveries', { status: view.value, cursor: page.next_cursor })
          }
          firstHref={cursor === undefined ? null : hrefWith('/deliveries', { status: view.value })}
        />
      </div>
    </section>
  );
}
