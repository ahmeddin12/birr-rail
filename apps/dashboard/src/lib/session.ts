import 'server-only';
import { cookies } from 'next/headers';

const COOKIE = 'birrrail_console_session';

/**
 * The session token, held in an httpOnly cookie: page scripts cannot read it, so an injected
 * script cannot steal it. SameSite=Strict keeps other sites from sending it along; Next's
 * server actions also refuse requests from another origin. The API key itself is never kept:
 * it is exchanged for this token at sign-in.
 */
export async function readSessionToken(): Promise<string | null> {
  return (await cookies()).get(COOKIE)?.value ?? null;
}

/** Lives exactly as long as the session the API issued. Server actions only. */
export async function storeSessionToken(token: string, expiresAt: string): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    // Browsers accept Secure cookies on http://localhost, so this holds in local production runs.
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    expires: new Date(expiresAt),
  });
}

export async function clearSessionToken(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
