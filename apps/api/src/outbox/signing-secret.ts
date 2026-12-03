import { createHmac } from 'node:crypto';

/**
 * A merchant's webhook signing secret, derived instead of stored: HMAC of the master key
 * (BIRRRAIL_WEBHOOK_SIGNING_KEY), the merchant id and the secret's version. The database holds
 * only the version, so a database leak alone reveals no secret. Rotating is version + 1.
 * The label keeps these HMACs from ever colliding with another use of the same key.
 */
export function deriveSigningSecret(
  masterKey: string,
  merchantId: string,
  version: number,
): string {
  const digest = createHmac('sha256', masterKey)
    .update(`birr-rail/webhook-signing-secret/v1:${merchantId}:${version}`)
    .digest('base64url');
  return `whsec_${digest}`;
}
