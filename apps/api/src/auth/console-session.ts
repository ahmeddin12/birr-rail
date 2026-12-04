import { createHash, randomBytes } from 'node:crypto';

/** Distinct from API keys (brk_test_), so the guard can tell the two apart by shape alone. */
const TOKEN_PREFIX = 'brs_';
const SECRET_BYTES = 32;
/** base64url of 32 bytes is always 43 characters. */
const TOKEN_PATTERN = /^brs_[A-Za-z0-9_-]{43}$/;

export interface GeneratedSessionToken {
  /** Goes to the Console's cookie once, never stored. */
  token: string;
  hash: string;
}

export function generateSessionToken(): GeneratedSessionToken {
  const token = TOKEN_PREFIX + randomBytes(SECRET_BYTES).toString('base64url');
  return { token, hash: hashSessionToken(token) };
}

/** Unsalted SHA-256, as for API keys: 256 random bits leave nothing to brute-force. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isWellFormedSessionToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}
