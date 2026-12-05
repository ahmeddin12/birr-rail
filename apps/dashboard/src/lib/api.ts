import 'server-only';
import { redirect } from 'next/navigation';
import type { ApiErrorBody } from './api-types';
import { apiBaseUrl } from './env';
import { readSessionToken } from './session';

/** An error answer from the API, kept whole so a page can show its code and request id. */
export class ApiCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    readonly details: Record<string, unknown> | null,
  ) {
    super(message);
    this.name = 'ApiCallError';
  }
}

export interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Call with this credential instead of the session: an API key at sign-in. */
  credential?: string;
}

/**
 * Calls the API as the signed-in person. Without a session, or with one the API no longer
 * accepts (expired, signed out, key revoked), the person is sent to sign in. Never cached:
 * every page shows things as they are now.
 */
export async function callApi(path: string, options: CallOptions = {}): Promise<unknown> {
  const credential = options.credential ?? (await readSessionToken());
  if (credential === null) {
    redirect('/login');
  }
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${credential}`,
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store',
  });
  if (response.status === 401 && options.credential === undefined) {
    redirect('/login?expired=1');
  }
  if (response.status === 204) {
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw toCallError(response.status, body);
  }
  return body;
}

function toCallError(status: number, body: unknown): ApiCallError {
  const error = (body as Partial<ApiErrorBody> | null)?.error;
  return new ApiCallError(
    status,
    error?.code ?? 'unexpected_response',
    error?.message ?? `The API answered HTTP ${status}.`,
    error?.request_id ?? null,
    error?.details ?? null,
  );
}
