export interface BackoffOptions {
  baseSeconds: number;
  maxSeconds: number;
}

/**
 * Exponential backoff with jitter: attempt 1 waits about baseSeconds, each later attempt about
 * twice as long, up to maxSeconds. Only the upper half is random, so a retry never comes sooner
 * than half its nominal delay, while failures that happened together (one provider outage) are
 * spread out instead of all retrying in the same second.
 */
export function backoffSeconds(
  attempt: number,
  options: BackoffOptions,
  random: () => number = Math.random,
): number {
  const nominal = Math.min(options.maxSeconds, options.baseSeconds * 2 ** (attempt - 1));
  return Math.ceil(nominal / 2 + random() * (nominal / 2));
}
