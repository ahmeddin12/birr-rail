import { ApiHeader } from '@nestjs/swagger';

/** Documents the Idempotency-Key header that every request creating something requires. */
export const ApiIdempotencyKey = () =>
  ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Unique per operation, 1 to 255 visible ASCII characters (a UUID, or your order id). Send the same key when you retry: the retry returns the first result instead of creating a second object.',
  });
