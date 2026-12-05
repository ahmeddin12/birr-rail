import Link from 'next/link';
import { StatusBadge } from '@/components/badge';
import { Notice } from '@/components/notice';
import { getWebhookEndpoint, getWebhookEvent } from '@/lib/console-api';
import { type SearchParams, single } from '@/lib/filters';
import { formatDateTime } from '@/lib/format';
import { describeDelivery } from '@/lib/timeline';
import { sendTest } from './actions';
import { EndpointForm } from './endpoint-form';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const query = await searchParams;
  const endpoint = await getWebhookEndpoint();
  const testId = single(query.test);
  const testEvent = testId === undefined ? null : await getWebhookEvent(testId);

  return (
    <section className="max-w-2xl space-y-8">
      <h1 className="text-xl font-semibold">Settings</h1>

      <section aria-labelledby="endpoint" className="space-y-3">
        <h2 id="endpoint" className="text-lg font-semibold">
          Webhook endpoint
        </h2>
        <p className="text-sm text-slate-600">
          Birr Rail posts every payment and refund event here, signed with your secret. Private,
          loopback and plain-http addresses are refused, and redirects are not followed.
        </p>
        {endpoint === null ? (
          <p className="text-sm text-slate-700">No endpoint is set: events are not sent yet.</p>
        ) : (
          <p className="text-sm text-slate-700">
            Sending to <span className="font-mono break-all">{endpoint.url}</span> with secret
            version {endpoint.secret_version}, last changed {formatDateTime(endpoint.updated_at)}.
          </p>
        )}
        <EndpointForm url={endpoint?.url ?? null} />
      </section>

      <section aria-labelledby="test" className="space-y-3">
        <h2 id="test" className="text-lg font-semibold">
          Test your endpoint
        </h2>
        <p className="text-sm text-slate-600">
          Sends a webhook.test event, signed and delivered like any other, with no payment involved.
        </p>
        {single(query.test_error) === undefined ? null : (
          <Notice kind="error">Set an endpoint first.</Notice>
        )}
        {testEvent === null ? null : (
          <div className="rounded-md border border-slate-200 bg-white p-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-xs">{testEvent.id}</span>
              <StatusBadge status={testEvent.status} />
              <Link href={`/settings?test=${testEvent.id}`} className="ml-auto underline">
                Refresh
              </Link>
            </div>
            <p className="mt-1 text-slate-700">{describeDelivery(testEvent).detail}</p>
          </div>
        )}
        <form action={sendTest}>
          <button
            type="submit"
            disabled={endpoint === null}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          >
            Send a test event
          </button>
        </form>
      </section>
    </section>
  );
}
