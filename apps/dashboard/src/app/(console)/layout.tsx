import Link from 'next/link';
import type { ReactNode } from 'react';
import { getMerchant } from '@/lib/console-api';
import { signOut } from './actions';

const NAV = [
  { href: '/payments', label: 'Payments' },
  { href: '/deliveries', label: 'Failed deliveries' },
  { href: '/reconciliation', label: 'Reconciliation' },
  { href: '/api-keys', label: 'API keys' },
  { href: '/settings', label: 'Settings' },
];

/** Every page in here needs a session: getMerchant() sends anyone without one to sign in. */
export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const merchant = await getMerchant();
  return (
    <>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/" className="font-semibold">
            Birr Rail Console
          </Link>
          <nav className="flex flex-wrap gap-4 text-sm">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="text-slate-600 hover:text-slate-900"
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="text-slate-600">{merchant.name}</span>
            <form action={signOut}>
              <button type="submit" className="text-slate-600 underline hover:text-slate-900">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </>
  );
}
