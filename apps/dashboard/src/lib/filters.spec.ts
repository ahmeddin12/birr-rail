import { describe, expect, it } from 'vitest';
import {
  hrefWith,
  isDay,
  nextDay,
  readPaymentSearch,
  safeReturnTo,
  single,
  toPaymentQuery,
} from './filters';

describe('single', () => {
  it('takes the first value, trimmed, and treats empty as absent', () => {
    expect(single(['a', 'b'])).toBe('a');
    expect(single('  order-7 ')).toBe('order-7');
    expect(single('')).toBeUndefined();
    expect(single(undefined)).toBeUndefined();
  });
});

describe('days', () => {
  it.each(['2026-12-04', '2024-02-29'])('accepts %s', (day) => {
    expect(isDay(day)).toBe(true);
  });

  it.each(['2026-02-30', '2026-13-01', '2026-1-4', '04/12/2026', ''])('rejects %s', (day) => {
    expect(isDay(day)).toBe(false);
  });

  it('finds the next day across months and years', () => {
    expect(nextDay('2026-12-04')).toBe('2026-12-05');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2024-02-28')).toBe('2024-02-29');
  });
});

describe('readPaymentSearch and toPaymentQuery', () => {
  it('turns whole days into Addis Ababa times, the last day included', () => {
    const { search, problems } = readPaymentSearch({
      status: 'failed',
      from: '2026-12-01',
      to: '2026-12-04',
      reference: 'order-1042',
    });

    expect(problems).toEqual([]);
    expect(toPaymentQuery(search)).toEqual({
      status: 'failed',
      created_from: '2026-12-01T00:00:00+03:00',
      created_to: '2026-12-05T00:00:00+03:00',
      merchant_reference: 'order-1042',
      cursor: undefined,
    });
  });

  it('drops values that are not valid and says why', () => {
    const { search, problems } = readPaymentSearch({ status: 'paid', from: 'yesterday' });

    expect(search.status).toBeUndefined();
    expect(search.from).toBeUndefined();
    expect(problems).toEqual(['Unknown status "paid".', '"yesterday" is not a date.']);
  });

  it('ignores a last day before the first day', () => {
    const { search, problems } = readPaymentSearch({ from: '2026-12-04', to: '2026-12-01' });

    expect(search.to).toBeUndefined();
    expect(problems).toHaveLength(1);
  });
});

describe('hrefWith', () => {
  it('leaves unset values out', () => {
    expect(hrefWith('/payments', { status: 'failed', cursor: undefined, reference: '' })).toBe(
      '/payments?status=failed',
    );
    expect(hrefWith('/payments', {})).toBe('/payments');
  });
});

describe('safeReturnTo', () => {
  it.each(['/deliveries', '/deliveries?status=dead&retried=evt_1', '/payments/3f2b9c1e-0d4a'])(
    'allows the Console path %s',
    (path) => {
      expect(safeReturnTo(path, '/')).toBe(path);
    },
  );

  it.each(['https://evil.example/', '//evil.example', 'javascript:alert(1)', '/x"><script>', null])(
    'refuses %s, which would leave the Console',
    (value) => {
      expect(safeReturnTo(value, '/deliveries')).toBe('/deliveries');
    },
  );
});
