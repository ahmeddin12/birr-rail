import 'server-only';
import { callApi } from './api';
import type { ConsoleSession, Merchant } from './api-types';

// One function per API call the Console makes. Typed here, once, so pages never cast.

export async function getMerchant(): Promise<Merchant> {
  return (await callApi('/v1/merchant')) as Merchant;
}

/** Exchanges an API key for a session. Throws ApiCallError (invalid_api_key) for a bad key. */
export async function openSession(apiKey: string): Promise<ConsoleSession> {
  return (await callApi('/v1/console/sessions', {
    method: 'POST',
    credential: apiKey,
  })) as ConsoleSession;
}

export async function closeSession(token: string): Promise<void> {
  await callApi('/v1/console/sessions/current', { method: 'DELETE', credential: token });
}
