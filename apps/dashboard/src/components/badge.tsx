import type { ReactNode } from 'react';
import type { Tone } from '@/lib/timeline';

const TONES: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-300',
  good: 'bg-emerald-50 text-emerald-800 ring-emerald-300',
  bad: 'bg-red-50 text-red-800 ring-red-300',
  warn: 'bg-amber-50 text-amber-900 ring-amber-300',
};

const STATUS_TONES: Record<string, Tone> = {
  succeeded: 'good',
  delivered: 'good',
  completed: 'good',
  auto_fixed: 'good',
  failed: 'bad',
  dead: 'bad',
  flagged: 'bad',
  expired: 'warn',
  no_endpoint: 'warn',
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

/** A status word in its colour: green when done, red when it needs a person, amber between. */
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONES[status] ?? 'neutral'}>{status.replace('_', ' ')}</Badge>;
}
