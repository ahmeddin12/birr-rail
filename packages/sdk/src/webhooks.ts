import { createHmac, timingSafeEqual } from 'node:crypto';
import type { WebhookEvent } from '@birr-rail/shared/api-types';

/** Header names as Node gives them to you: lowercase. */
export const WEBHOOK_SIGNATURE_HEADER = 'birr-rail-signature';
export const WEBHOOK_EVENT_ID_HEADER = 'birr-rail-event-id';

/** How far a delivery's timestamp may be from your clock, either way. Blocks replays. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

const SIGNATURE = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i;

/** The delivery is not a genuine, fresh Birr Rail event. Answer it with HTTP 400. */
export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

function signature(secret: string, timestamp: string, rawBody: string | Uint8Array): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
}

function isEvent(value: unknown): value is WebhookEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Record<string, unknown>;
  const data = event.data as Record<string, unknown> | null | undefined;
  return (
    event.object === 'event' &&
    typeof event.id === 'string' &&
    typeof event.type === 'string' &&
    typeof data === 'object' &&
    data !== null &&
    typeof data.object === 'object' &&
    data.object !== null
  );
}

/**
 * Checks that a delivery came from Birr Rail, unchanged and recently, and returns its event.
 *
 * Pass the body exactly as it arrived (a string or a Buffer), never parsed JSON: the signature
 * covers the bytes, and re-serializing changes them. Deliveries are at least once, so the same
 * event can arrive more than once: dedupe on event.id. They can also arrive out of order: to act
 * on a payment, retrieve it rather than trusting the copy in an older event.
 */
export function constructEvent(
  rawBody: string | Uint8Array,
  signatureHeader: string | readonly string[] | null | undefined,
  secret: string,
  toleranceSeconds: number = DEFAULT_TOLERANCE_SECONDS,
): WebhookEvent {
  if (typeof rawBody !== 'string' && !(rawBody instanceof Uint8Array)) {
    throw new TypeError(
      'constructEvent needs the raw request body, as a string or Buffer, exactly as received. ' +
        'Parsed JSON cannot be verified.',
    );
  }
  if (typeof secret !== 'string' || secret === '') {
    throw new TypeError('constructEvent needs your webhook signing secret.');
  }
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    throw new RangeError('toleranceSeconds must be a number of seconds, 0 or more.');
  }

  const header = typeof signatureHeader === 'string' ? signatureHeader : signatureHeader?.[0];
  if (
    header === undefined ||
    header === '' ||
    (Array.isArray(signatureHeader) && signatureHeader.length !== 1)
  ) {
    throw new WebhookSignatureError('Expected exactly one Birr-Rail-Signature header.');
  }
  const match = SIGNATURE.exec(header);
  if (match === null) {
    throw new WebhookSignatureError('The Birr-Rail-Signature header is not in the form t=…,v1=….');
  }
  const [, timestamp = '', digest = ''] = match;

  // Both are 32 bytes (the pattern fixes 64 hex digits), as timingSafeEqual requires.
  if (!timingSafeEqual(signature(secret, timestamp, rawBody), Buffer.from(digest, 'hex'))) {
    throw new WebhookSignatureError(
      'The signature does not match: wrong secret, or the body was changed or re-serialized.',
    );
  }
  const ageSeconds = Math.floor(Date.now() / 1000) - Number(timestamp);
  if (Math.abs(ageSeconds) > toleranceSeconds) {
    throw new WebhookSignatureError(
      `The signature is ${String(Math.abs(ageSeconds))} s from your clock, more than ${String(toleranceSeconds)} s allows: a replay, or a wrong clock.`,
    );
  }

  let event: unknown;
  try {
    const text =
      typeof rawBody === 'string'
        ? rawBody
        : new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
    event = JSON.parse(text);
  } catch {
    throw new WebhookSignatureError('The signed body is not JSON.');
  }
  if (!isEvent(event)) {
    throw new WebhookSignatureError('The signed body is not a Birr Rail event.');
  }
  return event;
}

/**
 * A valid Birr-Rail-Signature header for a body, for your tests: sign a fake delivery with a
 * test secret and send it to your own webhook handler.
 */
export function generateTestHeader(
  rawBody: string | Uint8Array,
  secret: string,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const timestamp = String(timestampSeconds);
  return `t=${timestamp},v1=${signature(secret, timestamp, rawBody).toString('hex')}`;
}

export const webhooks = { constructEvent, generateTestHeader };
