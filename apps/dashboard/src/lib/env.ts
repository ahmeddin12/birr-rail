import 'server-only';

/**
 * Where the Console server reaches the API. Read when first needed, not at import, so `next
 * build` works without it.
 */
export function apiBaseUrl(): string {
  const value = process.env.BIRRRAIL_API_URL;
  if (value === undefined || value === '') {
    throw new Error(
      'BIRRRAIL_API_URL is not set. Copy apps/dashboard/.env.example to apps/dashboard/.env.local.',
    );
  }
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BIRRRAIL_API_URL must be an http(s) URL.');
  }
  return value.replace(/\/+$/, '');
}
