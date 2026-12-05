// Dev and test helper: a merchant with something to look at in the Console, including a failed
// payment whose webhook could not be delivered. Prints JSON, used by the Console's smoke test.
// Usage (after `pnpm build`): pnpm --filter @birr-rail/api console:seed
import { randomUUID } from 'node:crypto';
import { createPaymentRequestSchema } from '@birr-rail/shared';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { ApiKeysService } from '../auth/api-keys.service.js';
import { loadLocalEnv } from '../config/load-local-env.js';
import { MerchantsService } from '../merchants/merchants.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

loadLocalEnv();

if (process.env.NODE_ENV === 'production') {
  process.stderr.write('Refusing to seed demo data in production.\n');
  process.exit(1);
}

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
try {
  const suffix = randomUUID().slice(0, 8);
  const merchant = await app.get(MerchantsService).create(`Console Demo ${suffix}`);
  const apiKey = await app.get(ApiKeysService).issue(merchant.id);
  const payments = app.get(PaymentsService);
  const prisma = app.get(PrismaService);

  // Both go through the real create path and the Sandbox: one waits for the customer, the
  // Sandbox declines the other.
  const create = async (reference: string, behavior: string) => {
    const outcome = await payments.create(
      merchant.id,
      createPaymentRequestSchema.parse({
        amount_minor: 120_000,
        merchant_reference: reference,
        metadata: { sandbox_behavior: behavior, contact: 'abebe@example.com' },
      }),
    );
    if (outcome.kind !== 'processed') throw new Error('The Sandbox did not answer');
    return outcome.payment;
  };
  await create(`demo-${suffix}-ok`, 'succeed');
  const declined = await create(`demo-${suffix}-declined`, 'decline');

  // The merchant was told about the decline, but its endpoint never answered. The dispatcher
  // would mark this dead after its last attempt; the seed does it at once, and says so.
  const event = await prisma.outboxEvent.findFirstOrThrow({
    where: { paymentId: declined.id, type: 'payment.failed' },
  });
  const url = 'http://127.0.0.1:9/demo-webhooks';
  await prisma.webhookDelivery.create({
    data: {
      outboxEventId: event.id,
      attempt: 1,
      url,
      error: 'connect ECONNREFUSED 127.0.0.1:9 (seeded)',
      durationMs: 3,
    },
  });
  await prisma.outboxEvent.update({
    where: { id: event.id },
    data: {
      status: 'dead',
      attempts: 1,
      lastError: 'connect ECONNREFUSED 127.0.0.1:9 (seeded)',
      finishedAt: new Date(),
    },
  });

  process.stdout.write(
    `${JSON.stringify({
      merchant_id: merchant.id,
      api_key: apiKey.key,
      failed_payment_id: declined.id,
      failed_payment_reference: declined.merchantReference,
      dead_event_id: `evt_${event.id}`,
    })}\n`,
  );
} finally {
  await app.close();
}
