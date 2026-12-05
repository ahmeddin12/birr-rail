'use server';

import { redirect } from 'next/navigation';
import { ApiCallError } from '@/lib/api';
import { openSession } from '@/lib/console-api';
import { storeSessionToken } from '@/lib/session';

export interface SignInState {
  error: string | null;
}

/**
 * Exchanges the API key for a session and keeps only the session token, in an httpOnly cookie.
 * The key is used for this one call and never stored, logged or sent back to the browser.
 */
export async function signIn(_previous: SignInState, form: FormData): Promise<SignInState> {
  const apiKey = form.get('api_key');
  if (typeof apiKey !== 'string' || !apiKey.trim().startsWith('brk_test_')) {
    return { error: 'Enter a Birr Rail API key. It starts with brk_test_.' };
  }
  try {
    const session = await openSession(apiKey.trim());
    await storeSessionToken(session.token, session.expires_at);
  } catch (error) {
    if (error instanceof ApiCallError && error.status === 401) {
      return { error: 'That API key is not valid, or it has been revoked.' };
    }
    throw error;
  }
  redirect('/');
}
