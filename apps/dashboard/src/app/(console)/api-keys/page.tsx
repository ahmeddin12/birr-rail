import { Badge } from '@/components/badge';
import { EmptyState, Notice } from '@/components/notice';
import { Pager } from '@/components/pager';
import { listApiKeys } from '@/lib/console-api';
import { type SearchParams, hrefWith, single } from '@/lib/filters';
import { formatDateTime } from '@/lib/format';
import { revokeKey } from './actions';
import { CreateKeyForm } from './create-key-form';

const ERRORS: Record<string, string> = {
  last_active_key: 'That is your only active key. Create another before revoking it.',
  api_key_not_found: 'That key no longer exists.',
};

export default async function ApiKeysPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const query = await searchParams;
  const cursor = single(query.cursor);
  const page = await listApiKeys(cursor);
  const revoked = single(query.revoked);
  const error = single(query.error);

  return (
    <section>
      <h1 className="text-xl font-semibold">API keys</h1>
      <p className="mt-1 text-sm text-slate-600">
        Your servers use these keys to call Birr Rail. You can have up to 10 active keys: create the
        new one, move your servers to it, then revoke the old one.
      </p>

      <div className="mt-4">
        <CreateKeyForm />
      </div>

      <div className="mt-6">
        {revoked === undefined ? null : <Notice kind="success">Key {revoked}… is revoked.</Notice>}
        {error === undefined ? null : <Notice kind="error">{ERRORS[error] ?? error}</Notice>}
        {page.data.length === 0 ? (
          <EmptyState>No keys.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">Key</th>
                  <th className="px-3 py-2 font-medium">Created</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {page.data.map((key) => (
                  <tr key={key.id} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 font-mono">
                      {key.prefix}…
                      {key.current ? (
                        <span className="ml-2 font-sans text-xs text-slate-500">
                          (you signed in with this one)
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(key.created_at)}
                    </td>
                    <td className="px-3 py-2">
                      {key.revoked_at === null ? (
                        <Badge tone="good">active</Badge>
                      ) : (
                        <Badge tone="neutral">revoked {formatDateTime(key.revoked_at)}</Badge>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {key.revoked_at !== null ? null : (
                        <form action={revokeKey}>
                          <input type="hidden" name="key_id" value={key.id} />
                          <button type="submit" className="text-sm text-red-700 underline">
                            {key.current ? 'Revoke (signs you out)' : 'Revoke'}
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          nextHref={
            page.next_cursor === null ? null : hrefWith('/api-keys', { cursor: page.next_cursor })
          }
          firstHref={cursor === undefined ? null : '/api-keys'}
        />
      </div>
    </section>
  );
}
