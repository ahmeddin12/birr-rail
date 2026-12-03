import { describe, expect, it } from 'vitest';
import { webhookEndpointRequestSchema } from './webhook-endpoints.js';

describe('webhookEndpointRequestSchema', () => {
  it('accepts a URL and defaults rotate_secret to false', () => {
    expect(webhookEndpointRequestSchema.parse({ url: 'https://shop.example/hooks' })).toEqual({
      url: 'https://shop.example/hooks',
      rotate_secret: false,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['a missing URL', {}],
    ['a non-http scheme', { url: 'ftp://shop.example/hooks' }],
    ['a javascript: URL', { url: 'javascript:alert(1)' }],
    ['a URL over 2048 characters', { url: `https://shop.example/${'a'.repeat(2048)}` }],
    ['an unknown field', { url: 'https://shop.example/hooks', secret: 'mine' }],
    ['rotate_secret as a string', { url: 'https://shop.example/hooks', rotate_secret: 'yes' }],
  ])('rejects %s', (_case, body) => {
    expect(webhookEndpointRequestSchema.safeParse(body).success).toBe(false);
  });
});
