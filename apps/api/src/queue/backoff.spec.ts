import { describe, expect, it } from 'vitest';
import { backoffSeconds } from './backoff.js';

const options = { baseSeconds: 5, maxSeconds: 3_600 };

describe('backoffSeconds', () => {
  it.each([
    [1, 5],
    [2, 10],
    [3, 20],
    [4, 40],
    [10, 2_560],
  ])('attempt %i waits between half and all of %i seconds', (attempt, nominal) => {
    expect(backoffSeconds(attempt, options, () => 0)).toBe(Math.ceil(nominal / 2));
    expect(backoffSeconds(attempt, options, () => 0.999_999)).toBe(nominal);
  });

  it('never exceeds the cap, however many attempts', () => {
    for (const attempt of [12, 13, 30, 50]) {
      expect(backoffSeconds(attempt, options, () => 0.999_999)).toBe(3_600);
    }
  });

  it('spreads retries out: the same attempt gets different delays', () => {
    const delays = new Set(Array.from({ length: 50 }, () => backoffSeconds(8, options)));
    expect(delays.size).toBeGreaterThan(10);
  });

  it('always waits at least a second', () => {
    expect(backoffSeconds(1, { baseSeconds: 1, maxSeconds: 10 }, () => 0)).toBe(1);
  });
});
