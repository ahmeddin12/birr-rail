import { ChapaProvider, type PaymentProvider, SandboxProvider } from '@birr-rail/provider-kit';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { SandboxChargesStore } from '../sandbox/sandbox-charges.store.js';

/** Every provider adapter this deployment can use, looked up by name. */
@Injectable()
export class PaymentProviders {
  private readonly byName: ReadonlyMap<string, PaymentProvider>;

  constructor(@Inject(ENV) env: Env, sandboxCharges: SandboxChargesStore) {
    const providers: PaymentProvider[] = [
      new SandboxProvider({
        checkoutBaseUrl: env.BIRRRAIL_SANDBOX_CHECKOUT_URL.replace(/\/+$/, ''),
        slowDelayMs: env.BIRRRAIL_SANDBOX_SLOW_MS,
        webhookSecret: env.BIRRRAIL_SANDBOX_WEBHOOK_SECRET,
        store: sandboxCharges,
      }),
    ];
    // Optional. The adapter refuses a live key itself, on top of the check in env.ts.
    if (
      env.BIRRRAIL_CHAPA_SECRET_KEY !== undefined &&
      env.BIRRRAIL_CHAPA_WEBHOOK_SECRET !== undefined
    ) {
      providers.push(
        new ChapaProvider({
          secretKey: env.BIRRRAIL_CHAPA_SECRET_KEY,
          webhookSecret: env.BIRRRAIL_CHAPA_WEBHOOK_SECRET,
        }),
      );
    }
    this.byName = new Map(providers.map((provider) => [provider.name, provider]));
  }

  /** The providers enabled on this deployment. */
  names(): string[] {
    return [...this.byName.keys()];
  }

  /** Undefined for a provider that is unknown or not configured on this deployment. */
  find(name: string): PaymentProvider | undefined {
    return this.byName.get(name);
  }

  get(name: string): PaymentProvider {
    const provider = this.byName.get(name);
    if (provider === undefined) {
      // Callers check find() first, or hold a name that was valid when stored.
      throw new Error(`No payment provider named "${name}"`);
    }
    return provider;
  }
}
