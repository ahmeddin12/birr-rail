import type { LookupAddress } from 'node:dns';
import { RESOLVER, type Resolver } from '../../src/outbox/destination-guard.js';

/**
 * A DNS the test controls: names map to whatever addresses a test sets, and can be changed
 * between calls to simulate DNS rebinding. Tests never depend on real DNS.
 */
export class FakeDns {
  private readonly records = new Map<string, string[]>([
    ['shop.example', ['93.184.215.14']],
    ['internal.example', ['10.0.0.5']],
    ['metadata.example', ['169.254.169.254']],
  ]);

  set(hostname: string, addresses: string[]): void {
    this.records.set(hostname, addresses);
  }

  readonly resolve: Resolver = (hostname) => {
    const addresses = this.records.get(hostname);
    if (addresses === undefined) return Promise.reject(new Error(`ENOTFOUND ${hostname}`));
    return Promise.resolve(
      addresses.map((address): LookupAddress => ({
        address,
        family: address.includes(':') ? 6 : 4,
      })),
    );
  };

  /** For bootApp({ providers }). */
  get provider() {
    return { token: RESOLVER, value: this.resolve };
  }
}
