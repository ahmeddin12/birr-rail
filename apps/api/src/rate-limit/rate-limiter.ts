export type TakeResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

interface Bucket {
  tokens: number;
  updatedAt: number;
}

/**
 * Token buckets: each key may make `perMinute` requests at once, and regains them steadily over
 * a minute. Kept in memory, which is right for one API process; several processes would each
 * allow the full rate, and would need a shared store instead.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerMs: number;

  constructor(
    private readonly perMinute: number,
    /** Milliseconds; injected so tests need not wait. */
    private readonly now: () => number = Date.now,
  ) {
    this.refillPerMs = perMinute / 60_000;
  }

  /** Spends one request of the key's allowance, if it has one. */
  take(key: string): TakeResult {
    const now = this.now();
    const tokens = this.tokensOf(this.buckets.get(key), now);
    if (tokens >= 1) {
      this.buckets.set(key, { tokens: tokens - 1, updatedAt: now });
      return { allowed: true };
    }
    this.buckets.set(key, { tokens, updatedAt: now });
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((1 - tokens) / this.refillPerMs / 1_000),
    };
  }

  /** Forgets keys whose allowance is full again: they are as good as new. Bounds the memory. */
  sweep(): void {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (this.tokensOf(bucket, now) >= this.perMinute) this.buckets.delete(key);
    }
  }

  get size(): number {
    return this.buckets.size;
  }

  private tokensOf(bucket: Bucket | undefined, now: number): number {
    if (bucket === undefined) return this.perMinute;
    return Math.min(this.perMinute, bucket.tokens + (now - bucket.updatedAt) * this.refillPerMs);
  }
}
