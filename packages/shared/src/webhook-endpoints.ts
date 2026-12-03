import { z } from 'zod';

/** Body of PUT /v1/merchant/webhook-endpoint. Whether the URL may be reached is checked by the API. */
export const webhookEndpointRequestSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  /** Issue a new signing secret. The old one stops working at once. */
  rotate_secret: z.boolean().default(false),
});

export type WebhookEndpointRequest = z.output<typeof webhookEndpointRequestSchema>;
