import { describe, expect, it, vi } from 'vitest';
import { ProviderUnavailableError } from '../provider.js';
import { ChapaProvider } from './chapa-provider.js';

const BASE = 'https://api.chapa.co/v1';

/** Answers each request with the next response in the list, recording the URLs asked for. */
function chapaAnswering(...pages: unknown[]) {
  const urls: string[] = [];
  const fetchMock = vi.fn((url: string) => {
    urls.push(url);
    const body = pages.shift();
    return Promise.resolve(
      body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 }),
    );
  });
  const chapa = new ChapaProvider({
    secretKey: 'CHASECK_TEST-listTestsKey',
    webhookSecret: 'list-tests-webhook-secret',
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { chapa, urls };
}

const page = (transactions: unknown[], next: string | null = null) => ({
  message: 'Transactions retrieved',
  status: 'success',
  data: { transactions, pagination: { per_page: 10, current_page: 1, next_page_url: next } },
});

const window = {
  from: new Date('2027-01-15T08:00:00.000Z'),
  to: new Date('2027-01-16T08:00:00.000Z'),
};

describe('ChapaProvider.listTransactions', () => {
  it('asks for the window in Chapa date format and maps each item', async () => {
    const { chapa, urls } = chapaAnswering(
      page([
        {
          status: 'success',
          ref_id: 'APfxuUjD3b8E',
          tx_ref: '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f',
          amount: '450.50',
          currency: 'ETB',
          customer: { email: 'abebe@example.com' },
        },
        // As chapa-go models it: no tx_ref at all.
        { status: 'failed', ref_id: 'APx2', amount: 100, currency: 'ETB' },
      ]),
    );

    expect(await chapa.listTransactions(window)).toEqual([
      {
        txRef: '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f',
        providerRef: 'APfxuUjD3b8E',
        status: 'succeeded',
        amountMinor: 45_050,
        currency: 'ETB',
      },
      { txRef: null, providerRef: 'APx2', status: 'failed', amountMinor: 10_000, currency: 'ETB' },
    ]);
    expect(urls).toEqual([
      `${BASE}/transactions?from_date=2027-01-15T08%3A00%3A00&to_date=2027-01-16T08%3A00%3A00`,
    ]);
  });

  it('follows next_page_url until there is none', async () => {
    const item = { status: 'success', ref_id: 'A', amount: '1', currency: 'ETB' };
    const { chapa, urls } = chapaAnswering(
      page([item], `${BASE}/transactions?page=2`),
      page([item], `${BASE}/transactions?page=3`),
      page([item]),
    );

    expect(await chapa.listTransactions(window)).toHaveLength(3);
    expect(urls.slice(1)).toEqual([`${BASE}/transactions?page=2`, `${BASE}/transactions?page=3`]);
  });

  it('refuses to follow a next page outside the Chapa API, where our key would be sent', async () => {
    const { chapa } = chapaAnswering(page([], 'https://evil.example/steal?page=2'));
    await expect(chapa.listTransactions(window)).rejects.toThrow(/outside the Chapa API/);
  });

  it('skips items it cannot read instead of failing the whole list', async () => {
    const { chapa } = chapaAnswering(
      page([
        { status: 'success', ref_id: 'ok', amount: '1.00', currency: 'ETB' },
        { status: 'refunded', ref_id: 'unknown-status', amount: '1.00', currency: 'ETB' },
        { status: 'success', ref_id: 'bad-amount', amount: '1.005', currency: 'ETB' },
        'not even an object',
      ]),
    );
    expect((await chapa.listTransactions(window)).map((t) => t.providerRef)).toEqual(['ok']);
  });

  it.each([
    ['an HTTP error', new Response('{}', { status: 500 })],
    ['an unreadable body', { status: 'success', data: {} }],
  ])('reports %s as an unknown answer', async (_case, answer) => {
    const { chapa } = chapaAnswering(answer);
    await expect(chapa.listTransactions(window)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});
