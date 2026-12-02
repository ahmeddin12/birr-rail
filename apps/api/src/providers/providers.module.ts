import { Module } from '@nestjs/common';
import { SandboxChargesStore } from '../sandbox/sandbox-charges.store.js';
import { PaymentProviders } from './payment-providers.js';

@Module({
  providers: [PaymentProviders, SandboxChargesStore],
  exports: [PaymentProviders, SandboxChargesStore],
})
export class ProvidersModule {}
