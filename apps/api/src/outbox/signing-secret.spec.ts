import { describe, expect, it } from 'vitest';
import { deriveSigningSecret } from './signing-secret.js';

const KEY = 'master-key-0123456789abcdef0123456789abcdef';
const MERCHANT = '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';

describe('deriveSigningSecret', () => {
  it('gives the same secret for the same key, merchant and version', () => {
    expect(deriveSigningSecret(KEY, MERCHANT, 1)).toBe(deriveSigningSecret(KEY, MERCHANT, 1));
  });

  it('looks like whsec_ plus 43 base64url characters (32 bytes)', () => {
    expect(deriveSigningSecret(KEY, MERCHANT, 1)).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  });

  it.each([
    ['another merchant', [KEY, 'a5c0e2a4-0000-4000-8000-000000000000', 1]],
    ['the next version (a rotation)', [KEY, MERCHANT, 2]],
    ['another master key', ['another-master-key-0123456789abcdef01234', MERCHANT, 1]],
  ] as const)('gives a different secret for %s', (_case, [key, merchant, version]) => {
    expect(deriveSigningSecret(key, merchant, version)).not.toBe(
      deriveSigningSecret(KEY, MERCHANT, 1),
    );
  });

  it('cannot be confused across merchants by shifting digits between id and version', () => {
    // "…f:12" must not equal "…f1:2": the separator keeps the fields apart.
    expect(deriveSigningSecret(KEY, `${MERCHANT}1`, 2)).not.toBe(
      deriveSigningSecret(KEY, MERCHANT, 12),
    );
  });
});
