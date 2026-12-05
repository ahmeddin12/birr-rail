import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  apiErrorBodySchema,
  paymentPageSchema,
  paymentSchema,
  refundSchema,
} from './api-schemas.js';
import type { ApiErrorBody, Page, Payment, Refund } from './api-types.js';

// If a response type gains, loses or changes a field, the documented schema must change too.
describe('the response schemas', () => {
  it('describe exactly the types the API builds its responses from', () => {
    expectTypeOf<z.output<typeof paymentSchema>>().toEqualTypeOf<Payment>();
    expectTypeOf<z.output<typeof refundSchema>>().toEqualTypeOf<Refund>();
    expectTypeOf<z.output<typeof paymentPageSchema>>().toEqualTypeOf<Page<Payment>>();
    expectTypeOf<z.output<typeof apiErrorBodySchema>>().toEqualTypeOf<ApiErrorBody>();
  });
});
