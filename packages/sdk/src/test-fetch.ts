// Test helpers: a fetch that answers from a script and records what it was sent.

/** A response, a thrown network error, or no answer until the request is aborted. */
export type Reply = Response | Error | 'hang';

export interface SentRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: RequestRedirect | undefined;
}

export function scriptedFetch(...replies: Reply[]): {
  fetch: typeof globalThis.fetch;
  sent: SentRequest[];
} {
  const sent: SentRequest[] = [];
  const scripted = ((input: URL | RequestInfo, init: RequestInit = {}) => {
    sent.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === 'string' ? init.body : undefined,
      redirect: init.redirect,
    });
    const reply = replies.shift();
    if (reply === undefined) return Promise.reject(new Error('No reply scripted for this request'));
    if (reply === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    }
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }) as typeof globalThis.fetch;
  return { fetch: scripted, sent };
}

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function apiError(
  status: number,
  type: string,
  code: string,
  headers: Record<string, string> = {},
): Response {
  return json(
    status,
    {
      error: { type, code, message: `${code} happened`, request_id: `req_${code}`, details: null },
    },
    headers,
  );
}

export const API_KEY = 'brk_test_TzQ1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u';

export const PAYMENT = {
  id: '0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01',
  object: 'payment',
  status: 'pending',
  amount_minor: 45_050,
  currency: 'ETB',
  provider: 'sandbox',
  provider_ref: 'sbx_1',
  merchant_reference: 'order-1042',
  checkout_url: 'https://api.test/sandbox/checkout/sbx_1',
  return_url: null,
  metadata: {},
  expires_at: null,
  created_at: '2026-12-05T09:00:00.000Z',
  updated_at: '2026-12-05T09:00:00.000Z',
} as const;
