import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateApiKey, isWellFormedApiKey } from './api-key.js';
import {
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
} from './console-session.js';

describe('generateSessionToken', () => {
  it('produces a well-formed token with 32 random bytes', () => {
    const { token } = generateSessionToken();
    expect(token).toMatch(/^brs_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token.slice('brs_'.length), 'base64url')).toHaveLength(32);
    expect(isWellFormedSessionToken(token)).toBe(true);
  });

  it('returns the SHA-256 hex digest of the token', () => {
    const { token, hash } = generateSessionToken();
    expect(hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hash).toBe(hashSessionToken(token));
  });

  it('never repeats a token', () => {
    const tokens = new Set(Array.from({ length: 1_000 }, () => generateSessionToken().token));
    expect(tokens.size).toBe(1_000);
  });
});

describe('isWellFormedSessionToken', () => {
  it.each([
    ['a truncated token', `brs_${'a'.repeat(42)}`],
    ['an over-long token', `brs_${'a'.repeat(44)}`],
    ['characters outside base64url', `brs_${'+'.repeat(43)}`],
    ['an empty string', ''],
  ])('rejects %s', (_label, value) => {
    expect(isWellFormedSessionToken(value)).toBe(false);
  });

  it('never mistakes an API key for a session token, or the reverse', () => {
    const { key } = generateApiKey();
    const { token } = generateSessionToken();
    expect(isWellFormedSessionToken(key)).toBe(false);
    expect(isWellFormedApiKey(token)).toBe(false);
  });
});
