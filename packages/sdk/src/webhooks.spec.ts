import { signTimestamped } from '@birr-rail/provider-kit';
import type { Payment } from '@birr-rail/shared/api-types';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { PAYMENT } from './test-fetch.js';
import { WebhookSignatureError, constructEvent, generateTestHeader } from './webhooks.js';

const SECRET = 'whsec_test_5Tq9nV2xL8';
const NOW = 1_796_461_200; // 2026-12-05T09:00:00Z, in seconds

const EVENT = {
  id: 'evt_9c4f2a77-1b5e-4d0c-8a3e-6f1d2b9c0e11',
  object: 'event',
  type: 'payment.succeeded',
  created_at: '2026-12-05T09:00:00.000Z',
  data: { object: { ...PAYMENT, status: 'succeeded' } },
};
const BODY = JSON.stringify(EVENT);

/** Signed exactly as the API's outbox dispatcher signs deliveries. */
const signed = (body: string | Buffer, at = NOW, secret = SECRET) =>
  signTimestamped(secret, body, at);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('constructEvent', () => {
  it('accepts a delivery signed the way the API signs it, and returns the event', () => {
    expect(constructEvent(BODY, signed(BODY), SECRET)).toEqual(EVENT);
  });

  it('accepts the body as a Buffer, as most frameworks give it', () => {
    const raw = Buffer.from(BODY, 'utf8');
    expect(constructEvent(raw, signed(raw), SECRET)).toEqual(EVENT);
  });

  it('accepts the header as a one-item array, as some frameworks give headers', () => {
    expect(constructEvent(BODY, [signed(BODY)], SECRET).id).toBe(EVENT.id);
  });

  it('returns a type that narrows on event.type', () => {
    const event = constructEvent(BODY, signed(BODY), SECRET);
    if (event.type === 'payment.succeeded') {
      expectTypeOf(event.data.object).toEqualTypeOf<Payment>();
    }
  });

  describe('refuses a delivery that is not genuine', () => {
    it.each([
      ['a changed body', BODY.replace('45050', '45051')],
      ['a re-serialized body', JSON.stringify(EVENT, null, 2)],
      ['an extra byte', `${BODY}\n`],
    ])('%s', (_label, received) => {
      expect(() => constructEvent(received, signed(BODY), SECRET)).toThrow(/does not match/);
    });

    it('signed with another secret', () => {
      expect(() => constructEvent(BODY, signed(BODY, NOW, 'whsec_other'), SECRET)).toThrow(
        WebhookSignatureError,
      );
    });

    it('whose timestamp was changed: the timestamp is signed too', () => {
      const header = signed(BODY, NOW - 600).replace(`t=${String(NOW - 600)}`, `t=${String(NOW)}`);
      expect(() => constructEvent(BODY, header, SECRET)).toThrow(/does not match/);
    });
  });

  describe('the timestamp window', () => {
    it.each([
      ['exactly 300 s old', NOW - 300],
      ['exactly 300 s ahead', NOW + 300],
    ])('accepts a delivery %s', (_label, at) => {
      expect(() => constructEvent(BODY, signed(BODY, at), SECRET)).not.toThrow();
    });

    it.each([
      ['301 s old: a replay', NOW - 301],
      ['301 s ahead', NOW + 301],
    ])('refuses a delivery %s', (_label, at) => {
      expect(() => constructEvent(BODY, signed(BODY, at), SECRET)).toThrow(/301 s from your clock/);
    });

    it('uses the tolerance it is given', () => {
      expect(() => constructEvent(BODY, signed(BODY, NOW - 30), SECRET, 10)).toThrow(
        WebhookSignatureError,
      );
      expect(() => constructEvent(BODY, signed(BODY, NOW - 600), SECRET, 900)).not.toThrow();
    });
  });

  describe('refuses a header that is', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty', ''],
      ['two headers', [signed(BODY), signed(BODY)]],
      ['an empty array', []],
    ])('%s', (_label, header) => {
      expect(() => constructEvent(BODY, header, SECRET)).toThrow(/exactly one/);
    });

    it.each([
      ['another scheme', signed(BODY).replace('v1=', 'v0=')],
      ['without a timestamp', signed(BODY).replace(/^t=\d+,/, '')],
      ['a short digest', signed(BODY).slice(0, -2)],
      ['with spaces', signed(BODY).replace(',', ', ')],
    ])('%s', (_label, header) => {
      expect(() => constructEvent(BODY, header, SECRET)).toThrow(/not in the form/);
    });
  });

  it('refuses a signed body that is not a Birr Rail event', () => {
    const notJson = 'hello';
    const notAnEvent = '{"object":"payment"}';
    expect(() => constructEvent(notJson, signed(notJson), SECRET)).toThrow(/not JSON/);
    expect(() => constructEvent(notAnEvent, signed(notAnEvent), SECRET)).toThrow(
      /not a Birr Rail event/,
    );
  });

  it('refuses parsed JSON with an explanation, since its bytes cannot be checked', () => {
    expect(() => constructEvent(EVENT as unknown as string, signed(BODY), SECRET)).toThrow(
      /raw request body/,
    );
  });

  it('refuses to run without a secret or with a negative tolerance', () => {
    expect(() => constructEvent(BODY, signed(BODY), '')).toThrow(TypeError);
    expect(() => constructEvent(BODY, signed(BODY), SECRET, -1)).toThrow(RangeError);
  });
});

describe('generateTestHeader', () => {
  it('signs exactly as the API does, so test deliveries pass constructEvent', () => {
    expect(generateTestHeader(BODY, SECRET, NOW)).toBe(signed(BODY));
    expect(constructEvent(BODY, generateTestHeader(BODY, SECRET), SECRET).id).toBe(EVENT.id);
  });
});
