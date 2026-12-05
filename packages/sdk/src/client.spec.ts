import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Client, type ClientOptions } from './client.js';
import { API_KEY, PAYMENT, json, scriptedFetch } from './test-fetch.js';
import { VERSION } from './version.js';
import { constructEvent } from './webhooks.js';

const valid: ClientOptions = { apiKey: API_KEY, baseUrl: 'https://api.test' };

describe('new Client', () => {
  it.each([
    ['missing', undefined, /missing/],
    ['empty', '', /missing/],
    ['a live-looking key', 'brk_live_TzQ1b2c3d4e5f6g7h8i9j0', /brk_test_/],
    ['some other secret', 'sk_live_51Hxyz', /brk_test_/],
    ['a key with a space', 'brk_test_abc def', /brk_test_/],
  ])('refuses an apiKey that is %s, without repeating it', (_label, apiKey, message) => {
    const create = () => new Client({ ...valid, apiKey: apiKey as unknown as string });
    expect(create).toThrow(message);
    if (apiKey !== undefined && apiKey !== '') {
      expect(create).not.toThrow(apiKey);
    }
  });

  it.each([
    'https://sandbox.example.com',
    'https://sandbox.example.com/birr-rail',
    'http://localhost:3004',
    'http://127.0.0.1:3004',
    'http://[::1]:3004',
  ])('accepts baseUrl %s', (baseUrl) => {
    expect(() => new Client({ ...valid, baseUrl })).not.toThrow();
  });

  it.each([
    ['plain http to another host', 'http://sandbox.example.com', /https/],
    ['a host that only starts with localhost', 'http://localhost.example.com', /https/],
    ['another protocol', 'ftp://sandbox.example.com', /https/],
    ['not a URL', 'sandbox.example.com', /absolute URL/],
    ['credentials', 'https://user:pass@sandbox.example.com', /credentials/],
    ['a query', 'https://sandbox.example.com/?key=1', /query/],
  ])('refuses a baseUrl with %s', (_label, baseUrl, message) => {
    expect(() => new Client({ ...valid, baseUrl })).toThrow(message);
  });

  it.each([
    [{ timeoutMs: 0 }],
    [{ timeoutMs: 1.5 }],
    [{ timeoutMs: 600_001 }],
    [{ maxRetries: -1 }],
    [{ maxRetries: 11 }],
    [{ maxRetries: Number.NaN }],
  ])('refuses %o', (options) => {
    expect(() => new Client({ ...valid, ...options })).toThrow(RangeError);
  });

  it('sends requests through the fetch it was given', async () => {
    const { fetch, sent } = scriptedFetch(json(200, PAYMENT));
    const client = new Client({ ...valid, baseUrl: 'http://localhost:3004/', fetch });
    await expect(client.payments.retrieve(PAYMENT.id)).resolves.toEqual(PAYMENT);
    expect(sent[0]?.url).toBe(`http://localhost:3004/v1/payments/${PAYMENT.id}`);
  });

  it('offers webhook verification on the client too', () => {
    expect(new Client(valid).webhooks.constructEvent).toBe(constructEvent);
  });
});

describe('VERSION', () => {
  it('is the version in package.json', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(VERSION).toBe(manifest.version);
  });
});
