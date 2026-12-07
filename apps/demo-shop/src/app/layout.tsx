import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Birr Rail demo shop',
  description: 'A pretend shop that takes test payments through Birr Rail.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div
          role="note"
          className="bg-amber-400 px-4 py-2 text-center text-sm font-medium text-amber-950"
        >
          Sandbox demo. Nothing here is for sale and no real money moves: payments go through Birr
          Rail&apos;s Sandbox provider.
        </div>
        <header className="border-b border-slate-200 bg-white">
          <nav className="mx-auto flex max-w-4xl items-center gap-6 px-4 py-3 text-sm">
            <Link href="/" className="font-semibold">
              Birr Rail demo shop
            </Link>
            <Link href="/" className="text-slate-600 hover:text-slate-900">
              Shop
            </Link>
            <Link href="/orders" className="text-slate-600 hover:text-slate-900">
              Orders
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-4xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
