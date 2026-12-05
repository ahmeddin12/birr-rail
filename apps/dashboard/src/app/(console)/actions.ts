'use server';

import { redirect } from 'next/navigation';
import { closeSession } from '@/lib/console-api';
import { clearSessionToken, readSessionToken } from '@/lib/session';

/** Ends the session at the API, so the token stops working everywhere, then drops the cookie. */
export async function signOut(): Promise<void> {
  const token = await readSessionToken();
  if (token !== null) {
    // Already expired or ended: nothing left to close, and signing out must still work.
    await closeSession(token).catch(() => undefined);
  }
  await clearSessionToken();
  redirect('/login');
}
