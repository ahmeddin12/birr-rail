import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SIGNATURE_TOLERANCE_SECONDS,
  hexDigestMatches,
  hmacSha256Hex,
  signTimestamped,
  verifyTimestamped,
} from './webhook-signature.js';

const SECRET = 'whsec_test_0123456789abcdef0123456789abcdef';
const NOW = 1_800_000_000;
const body = Buffer.from('{"id":"evt_1","amount":"450.50"}');

describe('hmacSha256Hex', () => {
  it('matches a plain node:crypto HMAC over the concatenated parts', () => {
    const expected = createHmac('sha256', SECRET).update('12.').update(body).digest('hex');
    expect(hmacSha256Hex(SECRET, '12.', body)).toBe(expected);
  });
});

describe('hexDigestMatches', () => {
  const digest = hmacSha256Hex(SECRET, body);

  it('accepts the same digest, in either case', () => {
    expect(hexDigestMatches(digest, digest)).toBe(true);
    expect(hexDigestMatches(digest, digest.toUpperCase())).toBe(true);
  });

  it.each([
    ['a different digest', hmacSha256Hex('other-secret', body)],
    ['an empty string', ''],
    ['a truncated digest', digest.slice(0, 63)],
    ['a digest with a trailing character', `${digest}0`],
    // Buffer.from('zz…', 'hex') would silently become an empty buffer without the format check.
    ['non-hex characters of the right length', 'z'.repeat(64)],
  ])('refuses %s without throwing', (_case, received) => {
    expect(hexDigestMatches(digest, received)).toBe(false);
  });
});

describe('signTimestamped / verifyTimestamped', () => {
  const header = signTimestamped(SECRET, body, NOW);

  it('produces t=<seconds>,v1=<hex> and verifies it', () => {
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(verifyTimestamped(SECRET, header, body, NOW)).toBe(true);
  });

  it('signs the exact bytes: one changed byte fails', () => {
    const tampered = Buffer.from('{"id":"evt_1","amount":"950.50"}');
    expect(verifyTimestamped(SECRET, header, tampered, NOW)).toBe(false);
  });

  it('signs the exact bytes: re-serialized JSON with different spacing fails', () => {
    const respaced = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 1));
    expect(verifyTimestamped(SECRET, header, respaced, NOW)).toBe(false);
  });

  it('refuses a signature made with another secret', () => {
    expect(verifyTimestamped('another-secret', header, body, NOW)).toBe(false);
  });

  it('binds the timestamp: moving it to look fresh breaks the signature', () => {
    const old = signTimestamped(SECRET, body, NOW - 3_600);
    const refreshed = old.replace(`t=${NOW - 3_600}`, `t=${NOW}`);
    expect(verifyTimestamped(SECRET, refreshed, body, NOW)).toBe(false);
  });

  it.each([
    ['at the edge in the past', -SIGNATURE_TOLERANCE_SECONDS, true],
    ['just past the edge in the past', -SIGNATURE_TOLERANCE_SECONDS - 1, false],
    ['at the edge in the future', SIGNATURE_TOLERANCE_SECONDS, true],
    ['just past the edge in the future', SIGNATURE_TOLERANCE_SECONDS + 1, false],
  ])('a timestamp %s is accepted: %s', (_case, offset, accepted) => {
    const signed = signTimestamped(SECRET, body, NOW + offset);
    expect(verifyTimestamped(SECRET, signed, body, NOW)).toBe(accepted);
  });

  it.each([
    '',
    'garbage',
    `v1=${'a'.repeat(64)},t=${NOW}`,
    `t=${NOW},v1=${'a'.repeat(63)}`,
    `t=${NOW},v1=${'a'.repeat(64)},v0=${'b'.repeat(64)}`,
    `t=-5,v1=${'a'.repeat(64)}`,
  ])('refuses the malformed header %j', (malformed) => {
    expect(verifyTimestamped(SECRET, malformed, body, NOW)).toBe(false);
  });
});
