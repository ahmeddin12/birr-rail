import type { IncomingMessage, ServerResponse } from 'node:http';

/** JSON needs no content of its own: nothing may load, run, or frame it. */
const API_POLICY =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Swagger UI: its own scripts only. Its markup uses inline styles. */
const DOCS_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * On every response. A route that serves a page of its own, like the Sandbox checkout, sets its
 * own Content-Security-Policy, which replaces this one. HSTS comes from the TLS proxy in front.
 */
export function securityHeaders(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
): void {
  const path = request.url ?? '';
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader(
    'Content-Security-Policy',
    path === '/docs' || path.startsWith('/docs/') ? DOCS_POLICY : API_POLICY,
  );
  // Payments and keys are nobody's to cache: not a proxy's, not a browser's.
  if (path.startsWith('/v1/')) response.setHeader('Cache-Control', 'no-store');
  next();
}
