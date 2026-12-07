import type { Options } from 'pino-http';
import type { Env } from '../config/env.js';
import { maskContact, maskUrl } from './mask.js';
import { REQUEST_ID_HEADER, assignRequestId, logContextFields } from './work-context.js';

export { REQUEST_ID_HEADER };

// Probes and scrapes hit these every few seconds and would drown out real traffic.
const PROBE_PATHS = new Set(['/health', '/ready', '/metrics']);

export function buildPinoHttpOptions(env: Pick<Env, 'BIRRRAIL_LOG_LEVEL'>): Options {
  return {
    level: env.BIRRRAIL_LOG_LEVEL,
    // Made by us, never taken from the client: see assignRequestId.
    genReqId: (request, response) => assignRequestId(request, response),
    // request_id and payment_id on every line, in the API and in the worker alike.
    mixin: logContextFields,
    // API keys travel in Authorization; dashboard sessions in cookies. Neither may reach the logs.
    // Webhook signatures too: Chapa-Signature is the same value on every webhook, so a logged
    // copy is as good as the secret to anyone who trusts that header alone.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        'req.headers["chapa-signature"]',
        'req.headers["x-chapa-signature"]',
        'req.headers["birr-rail-sandbox-signature"]',
      ],
      censor: '[redacted]',
    },
    // Bodies are never logged; URLs are, and a query can carry a customer's email or phone.
    serializers: { req: maskRequest },
    autoLogging: { ignore: (request) => PROBE_PATHS.has(request.url ?? '') },
  };
}

/** The serialized request with contact details masked in its URL and parsed query. */
function maskRequest(request: Record<string, unknown>): Record<string, unknown> {
  const { url, query } = request;
  return {
    ...request,
    ...(typeof url === 'string' ? { url: maskUrl(url) } : {}),
    ...(typeof query === 'object' && query !== null
      ? {
          query: Object.fromEntries(
            Object.entries(query).map(([name, value]) => [
              name,
              typeof value === 'string' ? maskContact(value) : value,
            ]),
          ),
        }
      : {}),
  };
}
