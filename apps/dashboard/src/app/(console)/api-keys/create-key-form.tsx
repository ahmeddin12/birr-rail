'use client';

import { useActionState } from 'react';
import { type CreateKeyState, createKey } from './actions';

const initial: CreateKeyState = { key: null, error: null };

export function CreateKeyForm() {
  const [state, action, pending] = useActionState(createKey, initial);
  return (
    <div>
      <form action={action}>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {pending ? 'Creating…' : 'Create a key'}
        </button>
      </form>
      {state.error === null ? null : (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {state.error}
        </p>
      )}
      {state.key === null ? null : (
        <div
          role="status"
          className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm"
        >
          <p className="font-medium text-emerald-900">
            Your new key. Copy it now: Birr Rail keeps only its hash, so it cannot be shown again.
          </p>
          <code className="mt-2 block font-mono break-all select-all">{state.key}</code>
        </div>
      )}
    </div>
  );
}
