// What the shop sells, and the Sandbox behaviours a visitor can try. Nothing is really for sale.

export interface Product {
  id: string;
  name: string;
  description: string;
  /** Integer santim. */
  amountMinor: number;
}

export const PRODUCTS: readonly Product[] = [
  {
    id: 'coffee-500g',
    name: 'Yirgacheffe coffee, 500 g',
    description: 'Washed, floral and bright. Roasted this week.',
    amountMinor: 45_050,
  },
  {
    id: 'jebena',
    name: 'Jebena',
    description: 'A hand-made clay pot for the coffee ceremony.',
    amountMinor: 120_000,
  },
  {
    id: 'sini-set',
    name: 'Six sini cups',
    description: 'Small cups without handles, for serving.',
    amountMinor: 35_000,
  },
];

export function findProduct(id: unknown): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}

export interface Behavior {
  /** Sent to Birr Rail as metadata.sandbox_behavior. */
  id: string;
  label: string;
  /** What the visitor will see, so they know what to look for. */
  expect: string;
}

export const BEHAVIORS: readonly Behavior[] = [
  {
    id: 'succeed',
    label: 'Pays normally',
    expect:
      'Pay on the checkout page. Birr Rail sends payment.succeeded and the order becomes paid.',
  },
  {
    id: 'decline',
    label: 'The provider declines',
    expect: 'The payment fails as soon as it is created: no checkout page, the order is failed.',
  },
  {
    id: 'duplicate_webhook',
    label: 'The provider sends its webhook three times',
    expect:
      'Birr Rail takes the payment once and tells the shop once: one payment.succeeded below, not three.',
  },
  {
    id: 'out_of_order',
    label: 'The provider sends a stale webhook after the real one',
    expect:
      'Birr Rail checks with the provider instead of believing either webhook: the order still ends paid.',
  },
  {
    id: 'never_confirms',
    label: 'The provider never sends its webhook',
    expect:
      'After you pay, the order waits. Birr Rail finds the payment itself, when the payment would expire (30 minutes) or at its hourly reconciliation, then tells the shop.',
  },
  {
    id: 'unavailable',
    label: 'The provider is down',
    expect:
      'Creating the payment fails with no clear outcome. The order says so and keeps the same Idempotency-Key, so trying again cannot charge twice.',
  },
];

export function findBehavior(id: unknown): Behavior | undefined {
  return BEHAVIORS.find((behavior) => behavior.id === id);
}
