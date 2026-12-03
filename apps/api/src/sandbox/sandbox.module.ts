import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module.js';
import { SandboxCheckoutController } from './sandbox-checkout.controller.js';
import { SandboxWebhookSender } from './sandbox-webhook-sender.js';

/** Birr Rail Sandbox's provider-side pages. SandboxChargesStore comes from ProvidersModule. */
@Module({
  imports: [ProvidersModule],
  controllers: [SandboxCheckoutController],
  providers: [SandboxWebhookSender],
})
export class SandboxModule {}
