import type { ReactNode } from 'react';

const STYLES = {
  info: 'border-slate-200 bg-white text-slate-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  error: 'border-red-200 bg-red-50 text-red-800',
};

/** A message at the top of a page: the result of an action, or a problem with the filters. */
export function Notice({ kind, children }: { kind: keyof typeof STYLES; children: ReactNode }) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`mb-4 rounded-md border px-3 py-2 text-sm ${STYLES[kind]}`}
    >
      {children}
    </div>
  );
}

/** What an empty list says: never just a blank table. */
export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-600">
      {children}
    </p>
  );
}
