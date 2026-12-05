import { describe, expect, it } from 'vitest';
import { maskContact } from './mask';

describe('maskContact', () => {
  it.each([
    ['abebe@example.com', 'a***@example.com'],
    ['contact tigist.k@shop.et today', 'contact t***@shop.et today'],
    ['a@b.et, kebede@mail.com', 'a***@b.et, k***@mail.com'],
    ['0911223344', '***3344'],
    ['+251 911 223 344', '***3344'],
    ['(011) 551-2345', '***2345'],
  ])('masks %s', (value, masked) => {
    expect(maskContact(value)).toBe(masked);
  });

  it.each([
    'order-1042',
    'INV-20261204001',
    'Abebe Books',
    '123456',
    'not@an-address',
    // A known limit: digits inside text are not treated as a phone number.
    'call me at 0911223344',
  ])('leaves %s as it is', (value) => {
    expect(maskContact(value)).toBe(value);
  });
});
