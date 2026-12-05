import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Badge, StatusBadge } from '@/components/badge';
import { EmptyState, Notice } from '@/components/notice';
import { RetryButton } from '@/components/retry-button';
import type { Payment, PaymentStatusChange } from '@/lib/api-types';
import { getPayment, getPaymentActivity } from '@/lib/console-api';
import { describeAttempt, explainReason } from '@/lib/explain';
import { type SearchParams, single } from '@/lib/filters';
import { formatAmount, formatDateTime } from '@/lib/format';
import { maskContact } from '@/lib/mask';
import { buildTimeline, describeDelivery } from '@/lib/timeline';

/** Why the payment is where it is, when that needs explaining. */
function whyText(payment: Payment, last: PaymentStatusChange | undefined): string | null {
  if (payment.status === 'created') {
    return 'The provider has not confirmed this payment yet. If that lasts more than a few minutes, the stuck-payment job asks the provider and settles it.';
  }
  if ((payment.status === 'failed' || payment.status === 'expired') && last !== undefined) {
    return explainReason(last.reason);
  }
  return null;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-all">{children}</dd>
    </div>
  );
}

export default async function PaymentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const payment = await getPayment(id);
  if (payment === null) notFound();
  const activity = await getPaymentActivity(payment.id);
  const timeline = buildTimeline({
    history: activity.history.data,
    providerWebhooks: activity.providerWebhooks.data,
    webhookEvents: activity.webhookEvents.data,
    refunds: activity.refunds.data,
  });
  const why = whyText(payment, activity.history.data.at(-1));
  const returnTo = `/payments/${payment.id}`;
  const retried = single(query.retried);
  const retryError = single(query.retry_error);
  const metadata = Object.entries(payment.metadata);

  return (
    <article className="space-y-8">
      <header>
        <Link href="/payments" className="text-sm text-slate-600 underline">
          ← Payments
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-lg font-semibold">{payment.id}</h1>
          <StatusBadge status={payment.status} />
        </div>
      </header>

      {retried === undefined ? null : (
        <Notice kind="success">Event {retried} is queued for delivery again.</Notice>
      )}
      {retryError === undefined ? null : (
        <Notice kind="error">The event could not be retried ({retryError}).</Notice>
      )}

      {why === null ? null : (
        <section
          aria-labelledby="why"
          className="rounded-md border border-amber-200 bg-amber-50 p-4"
        >
          <h2 id="why" className="font-medium text-amber-950">
            Why it is {payment.status}
          </h2>
          <p className="mt-1 text-sm text-amber-950">{why}</p>
        </section>
      )}

      <section aria-labelledby="summary">
        <h2 id="summary" className="sr-only">
          Summary
        </h2>
        <dl className="grid grid-cols-2 gap-4 rounded-md border border-slate-200 bg-white p-4 text-sm md:grid-cols-4">
          <Field label="Amount">{formatAmount(payment.amount_minor)}</Field>
          <Field label="Provider">{payment.provider}</Field>
          <Field label="Provider reference">{payment.provider_ref ?? '—'}</Field>
          <Field label="Your reference">
            {payment.merchant_reference === null ? '—' : maskContact(payment.merchant_reference)}
          </Field>
          <Field label="Created">{formatDateTime(payment.created_at)}</Field>
          <Field label="Last change">{formatDateTime(payment.updated_at)}</Field>
          <Field label="Checkout expires">
            {payment.expires_at === null ? '—' : formatDateTime(payment.expires_at)}
          </Field>
          <Field label="Return URL">{payment.return_url ?? '—'}</Field>
        </dl>
      </section>

      <section aria-labelledby="timeline">
        <h2 id="timeline" className="text-lg font-semibold">
          What happened
        </h2>
        {timeline.length === 0 ? (
          <EmptyState>Nothing has happened to this payment yet.</EmptyState>
        ) : (
          <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
            {timeline.map((entry, index) => (
              <li key={`${entry.at}-${String(index)}`} className="text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-500">{formatDateTime(entry.at)}</span>
                  <Badge tone={entry.tone}>{entry.title}</Badge>
                </div>
                <p className="mt-1 text-slate-700">{entry.detail}</p>
              </li>
            ))}
          </ol>
        )}
        {activity.history.has_more ||
        activity.providerWebhooks.has_more ||
        activity.webhookEvents.has_more ||
        activity.refunds.has_more ? (
          <p className="mt-2 text-xs text-slate-500">Showing the latest 100 of each kind.</p>
        ) : null}
      </section>

      <section aria-labelledby="deliveries">
        <h2 id="deliveries" className="text-lg font-semibold">
          Webhooks sent to you
        </h2>
        {activity.webhookEvents.data.length === 0 ? (
          <EmptyState>No webhook events for this payment yet.</EmptyState>
        ) : (
          <ul className="mt-3 space-y-3">
            {activity.webhookEvents.data.map((event) => (
              <li
                key={event.id}
                className="rounded-md border border-slate-200 bg-white p-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">{event.type}</span>
                  <StatusBadge status={event.status} />
                  <span className="font-mono text-xs text-slate-500">{event.id}</span>
                  <div className="ml-auto">
                    <RetryButton eventId={event.id} status={event.status} returnTo={returnTo} />
                  </div>
                </div>
                <p className="mt-1 text-slate-700">{describeDelivery(event).detail}</p>
                {event.deliveries.length === 0 ? null : (
                  <table className="mt-2 w-full text-left text-xs">
                    <thead className="text-slate-500">
                      <tr>
                        <th className="py-1 font-medium">Attempt</th>
                        <th className="py-1 font-medium">When</th>
                        <th className="py-1 font-medium">Result</th>
                        <th className="py-1 font-medium">Took</th>
                      </tr>
                    </thead>
                    <tbody>
                      {event.deliveries.map((attempt) => (
                        <tr key={`${String(attempt.attempt)}-${attempt.created_at}`}>
                          <td className="py-1">{attempt.attempt}</td>
                          <td className="py-1">{formatDateTime(attempt.created_at)}</td>
                          <td className="py-1">{describeAttempt(attempt)}</td>
                          <td className="py-1">{attempt.duration_ms} ms</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="refunds">
        <h2 id="refunds" className="text-lg font-semibold">
          Refunds
        </h2>
        {activity.refunds.data.length === 0 ? (
          <EmptyState>No refunds.</EmptyState>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {activity.refunds.data.map((refund) => (
              <li key={refund.id} className="flex flex-wrap items-center gap-3">
                <span className="font-mono">{formatAmount(refund.amount_minor)}</span>
                <StatusBadge status={refund.status} />
                <span className="text-slate-500">{formatDateTime(refund.created_at)}</span>
                {refund.failure_code === null ? null : (
                  <span className="text-red-700">{refund.failure_code}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {metadata.length === 0 ? null : (
        <section aria-labelledby="metadata">
          <h2 id="metadata" className="text-lg font-semibold">
            Metadata
          </h2>
          <dl className="mt-3 grid grid-cols-1 gap-2 text-sm md:grid-cols-2">
            {metadata.map(([key, value]) => (
              <div key={key} className="flex gap-2">
                <dt className="font-mono text-slate-500">{key}</dt>
                <dd className="break-all">{maskContact(String(value))}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </article>
  );
}
