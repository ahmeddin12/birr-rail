# Birr Rail demo shop

> **Sandbox demo.** Nothing here is for sale and no real money moves: payments go through Birr Rail's Sandbox provider.

A small merchant app that takes payments through [`@birr-rail/sdk`](../../packages/sdk/README.md), the way a real shop would. Pick a product and how the payment provider should behave, pay on the Sandbox checkout page, and the order page shows every webhook Birr Rail sent the shop and what the shop did with it.

The behaviours to try:

- **Pays normally.** One `payment.succeeded`, and the order is paid.
- **Declines.** The order fails at once.
- **Sends its webhook three times.** Birr Rail deduplicates the provider's webhooks, so the shop still hears about the payment once.
- **Sends a stale webhook after the real one.** Birr Rail asks the provider for the truth rather than believing either webhook.
- **Never sends its webhook.** Birr Rail finds the payment itself and tells the shop.
- **Is down.** The order says its payment's outcome is unknown, and paying again is safe.

## What it shows

It is a reference for the merchant's side of an integration, kept to what matters:

- **Idempotent buying.** The Buy form carries an order id made when the page was shown. The order is created with it, and the payment uses `order-<id>` as its Idempotency-Key. A double click, a retry or **Pay now** reaches the same order and the same payment, never a second charge (`src/app/actions.ts`).
- **Verified webhooks.** `constructEvent` checks every delivery against the raw body; anything else gets a 400 (`src/app/api/webhooks/birr-rail/route.ts`).
- **At most once per event.** The event id is recorded under a unique key, in the same transaction as the order update, so a redelivery changes nothing (`src/lib/orders.ts`).
- **No going backwards.** The handler reads the payment as it is now before opening a transaction, never during one. Inside the transaction it locks the order's row and applies a status only if it is further along than the one the order holds. A late or stale answer cannot undo a newer one (`src/lib/order-status.ts`).

The shop keeps its orders in its own database, apart from Birr Rail's, as a merchant would.

## Run it

With Birr Rail running locally (see the [quickstart](../../docs/quickstart.md)), its worker too (`pnpm dev:worker`), and `BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS=true` in `apps/api/.env`:

```sh
cp apps/demo-shop/.env.example apps/demo-shop/.env.local
pnpm build
pnpm --filter @birr-rail/api demo-shop:seed          # a merchant for the shop: prints two lines
# paste the two printed lines into apps/demo-shop/.env.local
pnpm --filter @birr-rail/demo-shop db:setup          # creates the shop's database
pnpm --filter @birr-rail/demo-shop dev               # http://localhost:3200
```

## Tests

- `pnpm --filter @birr-rail/demo-shop test`: unit tests.
- `pnpm --filter @birr-rail/demo-shop test:e2e`: the order store against a real database, `demo_shop_test` on the server in `BIRRRAIL_TEST_DATABASE_URL`. It includes one event delivered 20 times at once, and an older and a newer event racing, 20 rounds each.
- `pnpm --filter @birr-rail/demo-shop test:smoke` (after `pnpm build`): a real browser buys, pays on the Sandbox checkout, and the real worker delivers signed webhooks to the shop. Birr Rail, its worker and the shop run from their builds, on test databases.
