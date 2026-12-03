import type { LookupAddress } from 'node:dns';
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  BlockedDestinationError,
  type DestinationPolicy,
  checkDestination,
} from './destination-guard.js';

export interface DeliveryResult {
  /** Null when no HTTP response arrived: blocked, timed out or could not connect. */
  statusCode: number | null;
  error: string | null;
  durationMs: number;
}

const TIMEOUT_MS = 10_000;
/** A merchant's response body is read and discarded, up to this size. */
const MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * POSTs a webhook body to a merchant's URL, safely:
 * - the destination is checked first (no private, loopback or metadata addresses), and the
 *   connection then goes to the address that was checked. A second DNS lookup could answer with
 *   a private address after the check (DNS rebinding), so the lookup is pinned;
 * - redirects are not followed: a 3xx is a failed delivery, not a hop to wherever it points;
 * - it gives up after 10 seconds and reads at most 64 KiB of the response.
 * Never throws: every outcome is a DeliveryResult.
 */
export async function postWebhook(
  url: string,
  body: string,
  headers: Record<string, string>,
  policy: DestinationPolicy,
): Promise<DeliveryResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  let addresses: LookupAddress[];
  try {
    addresses = await checkDestination(url, policy);
  } catch (error) {
    const problem = error instanceof BlockedDestinationError ? error.problem : 'invalid_url';
    return { statusCode: null, error: `destination refused: ${problem}`, durationMs: elapsed() };
  }
  const [pinned] = addresses;
  if (pinned === undefined) {
    return { statusCode: null, error: 'destination refused: unresolvable', durationMs: elapsed() };
  }

  try {
    const statusCode = await send(new URL(url), body, headers, pinnedLookup(pinned));
    return { statusCode, error: null, durationMs: elapsed() };
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { statusCode: null, error: message.slice(0, 500), durationMs: elapsed() };
  }
}

/** Answers every lookup with the one address that passed the check. */
function pinnedLookup(pinned: LookupAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      (callback as (error: null, addresses: LookupAddress[]) => void)(null, [pinned]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  };
}

function send(
  url: URL,
  body: string,
  headers: Record<string, string>,
  lookup: LookupFunction,
): Promise<number> {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      lookup,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    outgoing.on('error', reject);
    outgoing.on('response', (response: IncomingMessage) => {
      let received = 0;
      response.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > MAX_RESPONSE_BYTES) response.destroy();
      });
      response.on('close', () => {
        resolve(response.statusCode ?? 0);
      });
      response.on('error', () => {
        resolve(response.statusCode ?? 0);
      });
    });
    outgoing.end(body);
  });
}
