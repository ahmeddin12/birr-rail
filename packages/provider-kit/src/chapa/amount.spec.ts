import { describe, expect, it } from 'vitest';
import { birrToSantim, santimToBirr } from './amount.js';

describe('santimToBirr', () => {
  it.each([
    [45_050, '450.50'],
    [45_000, '450.00'],
    [100, '1.00'],
    [99, '0.99'],
    [1, '0.01'],
    [0, '0.00'],
    [1_000_000_000, '10000000.00'],
    [Number.MAX_SAFE_INTEGER, '90071992547409.91'],
  ])('%i santim is "%s" birr', (santim, birr) => {
    expect(santimToBirr(santim)).toBe(birr);
  });

  it.each([-1, 0.5, 450.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'refuses %s',
    (santim) => {
      expect(() => santimToBirr(santim)).toThrow(RangeError);
    },
  );
});

describe('birrToSantim', () => {
  it.each<[string | number, number]>([
    ['450.50', 45_050],
    ['450.5', 45_050],
    ['450', 45_000],
    ['450.500', 45_050],
    ['0.01', 1],
    ['0', 0],
    ['10000000.00', 1_000_000_000],
    [450.5, 45_050],
    [450, 45_000],
    [100, 10_000],
    [3.5, 350],
    // 0.29 * 100 is 28.999999999999996 in floating point. Reading the text avoids it.
    [0.29, 29],
    ['0.29', 29],
    [1.15, 115],
    [4.35, 435],
  ])('%j birr is %i santim', (birr, santim) => {
    expect(birrToSantim(birr)).toBe(santim);
  });

  it.each<[string, string | number]>([
    ['a fraction of a santim', '450.505'],
    ['a fraction of a santim as a number', 450.505],
    ['float arithmetic residue', 0.1 + 0.2],
    ['a negative amount', '-450.50'],
    ['a negative number', -1],
    ['a leading plus', '+450'],
    ['a leading zero', '0450.50'],
    ['a trailing dot', '450.'],
    ['a leading dot', '.50'],
    ['thousands separators', '1,000.00'],
    ['whitespace', ' 450.50'],
    ['an empty string', ''],
    ['exponent notation', '4.5e2'],
    ['a number printed in exponent form', 1e21],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a number too large to have been parsed exactly', 1e13],
    ['text beyond the safe integer range', '90071992547409.92'],
  ])('refuses %s', (_case, birr) => {
    expect(() => birrToSantim(birr)).toThrow(RangeError);
  });

  it('round-trips every santim amount from 0 to 100,000 and a sample up to the cap', () => {
    const samples = Array.from({ length: 100_001 }, (_, index) => index);
    for (let step = 0; step < 10_000; step += 1) {
      samples.push(Math.floor(Math.random() * 1_000_000_000) + 1);
    }
    // Plain comparisons in the loop and one assertion at the end: 220,000 expect() calls are slow.
    const mismatches = samples.filter((santim) => {
      const birr = santimToBirr(santim);
      // The same amount arriving as a JSON number, as Chapa's verify endpoint sends it.
      return birrToSantim(birr) !== santim || birrToSantim(JSON.parse(birr) as number) !== santim;
    });
    expect(mismatches).toEqual([]);
  });
});
