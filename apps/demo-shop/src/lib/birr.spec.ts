import { describe, expect, it } from 'vitest';
import { formatBirr } from './birr';

describe('formatBirr', () => {
  it.each([
    [0, '0.00 birr'],
    [5, '0.05 birr'],
    [100, '1.00 birr'],
    [45_050, '450.50 birr'],
    [120_000, '1,200.00 birr'],
    [1_000_000_000, '10,000,000.00 birr'],
  ])('%i santim is %s', (santim, text) => {
    expect(formatBirr(santim)).toBe(text);
  });

  it.each([[-1], [10.5], [Number.NaN], [2 ** 53]])('refuses %d', (santim) => {
    expect(() => formatBirr(santim)).toThrow(RangeError);
  });
});
