import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limiter.js';

function clock() {
  let now = 1_000_000;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('RateLimiter', () => {
  it('allows a burst of the whole minute’s allowance, then refuses with how long to wait', () => {
    const time = clock();
    const limiter = new RateLimiter(60, time.now);

    for (let i = 0; i < 60; i += 1) expect(limiter.take('a')).toEqual({ allowed: true });
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('gives the allowance back steadily, not all at the end of the minute', () => {
    const time = clock();
    const limiter = new RateLimiter(6, time.now); // one request every 10 seconds
    for (let i = 0; i < 6; i += 1) limiter.take('a');

    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 10 });
    time.advance(4_000);
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 6 });
    time.advance(6_000);
    expect(limiter.take('a')).toEqual({ allowed: true });
    expect(limiter.take('a')).toEqual({ allowed: false, retryAfterSeconds: 10 });
  });

  it('never banks more than one minute’s allowance', () => {
    const time = clock();
    const limiter = new RateLimiter(3, time.now);
    limiter.take('a');
    time.advance(3_600_000); // an hour idle: 180 requests' worth, if it could save them up
    for (let i = 0; i < 3; i += 1) expect(limiter.take('a').allowed).toBe(true);
    expect(limiter.take('a').allowed).toBe(false);
  });

  it('keeps each key’s allowance apart', () => {
    const limiter = new RateLimiter(1, clock().now);
    expect(limiter.take('a').allowed).toBe(true);
    expect(limiter.take('a').allowed).toBe(false);
    expect(limiter.take('b').allowed).toBe(true);
  });

  it('forgets keys whose allowance is full again, and only those', () => {
    const time = clock();
    const limiter = new RateLimiter(60, time.now);
    limiter.take('refilled'); // one request back after a second
    for (let i = 0; i < 60; i += 1) limiter.take('drained'); // a whole minute back
    time.advance(30_000);

    limiter.sweep();

    expect(limiter.size).toBe(1);
    // The one kept still remembers what it spent: half the allowance is back.
    for (let i = 0; i < 30; i += 1) expect(limiter.take('drained').allowed).toBe(true);
    expect(limiter.take('drained').allowed).toBe(false);
  });
});
