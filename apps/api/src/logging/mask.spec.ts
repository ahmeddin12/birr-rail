import { describe, expect, it } from 'vitest';
import { maskContact, maskUrl } from './mask.js';

describe('maskContact', () => {
  it.each([
    ['abebe@example.com', 'a***@example.com'],
    ['order for abebe.k@shop.et today', 'order for a***@shop.et today'],
    ['0911223344', '***44'],
    ['+251 911 223 344', '***44'],
    ['+251-911-223-344', '***44'],
  ])('masks %s', (value, masked) => {
    expect(maskContact(value)).toBe(masked);
  });

  it.each(['order-1042', '2026-12-05', 'INV-20261205-0001', '45050', '1234567'])(
    'leaves %s alone: references, dates and short numbers are not contact details',
    (value) => {
      expect(maskContact(value)).toBe(value);
    },
  );
});

describe('maskUrl', () => {
  it('masks contact details in query values, and only there', () => {
    expect(
      maskUrl('/v1/payments?merchant_reference=abebe%40example.com&status=failed&limit=20'),
    ).toBe('/v1/payments?merchant_reference=a***%40example.com&status=failed&limit=20');
    expect(maskUrl('/v1/payments?merchant_reference=0911223344')).toBe(
      '/v1/payments?merchant_reference=***44',
    );
  });

  it('leaves a URL without a query alone', () => {
    expect(maskUrl('/v1/payments/0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01')).toBe(
      '/v1/payments/0b3f6a52-8d1e-4c4f-9a57-0f6f1f1d2e01',
    );
  });
});
