import { createHmac, timingSafeEqual } from 'node:crypto';

const HEX_SHA256 = /^[0-9a-f]{64}$/i;

/** Webhooks Birr Rail signs itself carry "t=<unix seconds>,v1=<hex HMAC-SHA256>". */
const TIMESTAMPED_HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i;

/** How far a signed timestamp may be from our clock before the webhook is refused as a replay. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export function hmacSha256Hex(secret: string, ...parts: (string | Buffer)[]): string {
  const hmac = createHmac('sha256', secret);
  for (const part of parts) hmac.update(part);
  return hmac.digest('hex');
}

/**
 * Compares a received hex digest with the expected one in constant time, so response timing
 * reveals nothing about how many characters matched. Anything that is not exactly 64 hex
 * characters is refused first: Buffer.from(value, 'hex') silently drops invalid characters.
 */
export function hexDigestMatches(expectedHex: string, receivedHex: string): boolean {
  if (!HEX_SHA256.test(receivedHex)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(receivedHex, 'hex'));
}

/**
 * Signs `${timestamp}.${body}`. Binding the timestamp into the signature lets the receiver refuse
 * an old webhook replayed later, which a signature over the body alone cannot do.
 */
export function signTimestamped(
  secret: string,
  rawBody: string | Buffer,
  timestampSeconds: number,
): string {
  return `t=${timestampSeconds},v1=${hmacSha256Hex(secret, `${timestampSeconds}.`, rawBody)}`;
}

export function verifyTimestamped(
  secret: string,
  header: string,
  rawBody: Buffer,
  nowSeconds: number,
): boolean {
  const match = TIMESTAMPED_HEADER.exec(header);
  if (match === null) return false;
  const [, timestamp = '', digest = ''] = match;
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  return hexDigestMatches(hmacSha256Hex(secret, `${timestamp}.`, rawBody), digest);
}
