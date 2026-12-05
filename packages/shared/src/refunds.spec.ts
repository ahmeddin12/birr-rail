import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { CreateRefundParams } from './api-types.js';
import { createRefundRequestSchema } from './refunds.js';

describe('createRefundRequestSchema', () => {
  it('accepts an empty body: refund everything left', () => {
    expect(createRefundRequestSchema.parse({})).toEqual({});
  });

  it('accepts an amount and a reason', () => {
    expect(createRefundRequestSchema.parse({ amount_minor: 1_000, reason: 'damaged' })).toEqual({
      amount_minor: 1_000,
      reason: 'damaged',
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['a zero amount', { amount_minor: 0 }],
    ['a negative amount', { amount_minor: -100 }],
    ['birr as a decimal', { amount_minor: 10.5 }],
    ['an empty reason', { reason: '' }],
    ['a reason over 500 characters', { reason: 'r'.repeat(501) }],
    ['an unknown field', { amount: 100 }],
  ])('rejects %s', (_case, body) => {
    expect(createRefundRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('CreateRefundParams', () => {
  it('is exactly what the schema accepts', () => {
    expectTypeOf<CreateRefundParams>().toEqualTypeOf<z.input<typeof createRefundRequestSchema>>();
  });
});
