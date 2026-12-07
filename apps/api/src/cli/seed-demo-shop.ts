// Dev and test helper: a merchant for the demo shop (apps/demo-shop), with its webhook URL set.
// Prints the two settings the shop needs, as lines for its .env.local, or as JSON with --json.
// Usage (after `pnpm build`):
//   pnpm --filter @birr-rail/api demo-shop:seed [webhook URL] [--json]
// The URL defaults to the shop on localhost, which the API accepts only with
// BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS=true (development only).
import { webhookEndpointRequestSchema } from '@birr-rail/shared';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { ApiKeysService } from '../auth/api-keys.service.js';
import { loadLocalEnv } from '../config/load-local-env.js';
import { MerchantsService } from '../merchants/merchants.service.js';
import { WebhookEndpointsService } from '../outbox/webhook-endpoints.service.js';

loadLocalEnv();

if (process.env.NODE_ENV === 'production') {
  process.stderr.write('Refusing to seed demo data in production.\n');
  process.exit(1);
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const { url } = webhookEndpointRequestSchema.parse({
  url: args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:3200/api/webhooks/birr-rail',
});

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const merchant = await app.get(MerchantsService).create('Demo Shop');
  const apiKey = await app.get(ApiKeysService).issue(merchant.id);
  // The same checks as PUT /v1/merchant/webhook-endpoint, including which addresses are allowed.
  const { secret } = await app.get(WebhookEndpointsService).save(merchant.id, url, false);
  if (secret === null) throw new Error('A new webhook endpoint came back without its secret');

  process.stdout.write(
    json
      ? `${JSON.stringify({ merchant_id: merchant.id, api_key: apiKey.key, webhook_secret: secret })}\n`
      : [
          `# Demo Shop merchant ${merchant.id}, webhooks to ${url}`,
          '# Add to apps/demo-shop/.env.local. Shown once: neither can be recovered.',
          `BIRRRAIL_API_KEY=${apiKey.key}`,
          `BIRRRAIL_WEBHOOK_SECRET=${secret}`,
          '',
        ].join('\n'),
  );
} finally {
  await app.close();
}
