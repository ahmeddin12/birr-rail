import { describe, expect, it } from 'vitest';
import { formatAmount, formatDateTime, shortId } from './format';

describe('formatAmount', () => {
  it.each([
    [45_050, 'ETB 450.50'],
    [1, 'ETB 0.01'],
    [0, 'ETB 0.00'],
    [100_000, 'ETB 1,000.00'],
    [123_456_789, 'ETB 1,234,567.89'],
    [1_000_000_000, 'ETB 10,000,000.00'],
  ])('%i santim is shown as "%s"', (santim, text) => {
    expect(formatAmount(santim)).toBe(text);
  });

  it('refuses what is not a whole number of santim, rather than show a wrong amount', () => {
    expect(() => formatAmount(450.5)).toThrow(RangeError);
  });
});

describe('formatDateTime', () => {
  it('shows Addis Ababa time, three hours ahead of UTC', () => {
    expect(formatDateTime('2026-12-04T21:30:05.000Z')).toBe('05 Dec 2026, 00:30:05 EAT');
  });
});

describe('shortId', () => {
  it('keeps the first 8 characters, without the evt_ prefix', () => {
    expect(shortId('3f2b9c1e-0d4a-4c3b-9a7e-1c2d3e4f5a6b')).toBe('3f2b9c1e');
    expect(shortId('evt_3f2b9c1e-0d4a-4c3b-9a7e-1c2d3e4f5a6b')).toBe('3f2b9c1e');
  });
});
