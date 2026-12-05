import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SandboxBanner } from '@/components/sandbox-banner';
import './globals.css';

export const metadata: Metadata = {
  title: 'Birr Rail Console',
  description: 'See what happened to every payment, fix deliveries and read reconciliation.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SandboxBanner />
        {children}
      </body>
    </html>
  );
}
