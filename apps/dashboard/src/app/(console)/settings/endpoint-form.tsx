'use client';

import { useActionState } from 'react';
import { type EndpointState, saveEndpoint } from './actions';

const initial: EndpointState = { saved: false, secret: null, error: null };

export function EndpointForm({ url }: { url: string | null }) {
  const [state, action, pending] = useActionState(saveEndpoint, initial);
  return (
    <div>
      <form action={action} className="space-y-3 text-sm">
        <label className="block">
          <span className="text-slate-700">Endpoint URL</span>
          <input
            name="url"
            type="url"
            required
            defaultValue={url ?? ''}
            placeholder="https://shop.example/birr-rail/webhooks"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 font-mono"
          />
        </label>
        {url === null ? null : (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="rotate_secret" />
            <span>Issue a new signing secret (the old one stops working at once)</span>
          </label>
        )}
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white disabled:opacity-60"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </form>
      {state.error === null ? null : (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {state.error}
        </p>
      )}
      {state.saved && state.secret === null ? (
        <p role="status" className="mt-2 text-sm text-emerald-800">
          Saved.
        </p>
      ) : null}
      {state.secret === null ? null : (
        <div
          role="status"
          className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm"
        >
          <p className="font-medium text-emerald-900">
            Saved. Your signing secret, shown once: use it to check the Birr-Rail-Signature header
            on every webhook.
          </p>
          <code className="mt-2 block font-mono break-all select-all">{state.secret}</code>
        </div>
      )}
    </div>
  );
}
