# Testing with the Sandbox provider

> **Sandbox only.** Birr Rail never moves real money. The Sandbox provider is Birr Rail's own stand-in for a payment provider: nothing here reaches a real one.

Payments use the Sandbox provider unless you ask for another (`"provider": "sandbox"` is the default). It behaves like a real provider: it gives each payment a checkout page, takes the customer's decision there, and sends Birr Rail a signed webhook. You choose how it behaves per payment, with `metadata.sandbox_behavior`:

```js
await birrRail.payments.create({
  amount_minor: 45_050,
  metadata: { sandbox_behavior: 'duplicate_webhook' },
});
```

## Behaviours

| `sandbox_behavior`  | What the Sandbox does                                                       | What you see                                                                                                               |
| ------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `succeed` (default) | Opens a checkout page; sends one webhook once the customer pays or declines | `pending`, then `succeeded` (Pay) or `failed` (Decline) and the matching event                                             |
| `decline`           | Refuses the payment when it is created                                      | The create answers 201 with a `failed` payment; `GET /v1/payments/{id}/history` says why                                   |
| `unavailable`       | Does not answer: an outage                                                  | The create answers `502 provider_unavailable`. The payment was recorded and a background job resolves it                   |
| `slow`              | Answers the create after a delay (3 seconds by default)                     | A slow create. Useful to test your timeouts; it still succeeds                                                             |
| `duplicate_webhook` | Sends Birr Rail the same webhook three times at once                        | One status change and one event: Birr Rail deduplicates them                                                               |
| `out_of_order`      | Sends the real webhook, then an older one claiming the opposite outcome     | The real outcome. Birr Rail asks the provider for the truth instead of believing either webhook                            |
| `never_confirms`    | Takes the payment but never sends a webhook: a lost webhook                 | The payment stays `pending` until a background job asks the Sandbox (reconciliation, or at `expires_at`); it then succeeds |

On the checkout page, **Pay** makes the payment succeed and **Decline** makes it fail.

The webhook behaviours (`duplicate_webhook`, `out_of_order`, `never_confirms`) shape what the provider sends to Birr Rail, not what Birr Rail sends you. They show Birr Rail absorbing a provider's mistakes. Your endpoint must still dedupe and tolerate order on its own, because Birr Rail's own deliveries are at least once; see [Webhooks](webhooks.md).

An unknown `sandbox_behavior` makes the payment fail at once, with the reason `sandbox_unknown_behavior` in its history, so a typo cannot pass silently as `succeed`.

## Testing your webhook handler

Your tests should not need a running Birr Rail. Sign a fake delivery with a test secret, and send it to your handler:

```js
import { generateTestHeader } from '@birr-rail/sdk';

const body = JSON.stringify({
  id: 'evt_test_1',
  object: 'event',
  type: 'payment.succeeded',
  created_at: new Date().toISOString(),
  data: { object: { id: 'a-payment-id', object: 'payment', status: 'succeeded' } },
});
const response = await fetch('http://localhost:4000/webhooks', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Birr-Rail-Signature': generateTestHeader(body, 'the-secret-your-handler-uses'),
  },
  body,
});
```

Worth testing: a valid delivery is handled once; the same event id twice does nothing the second time; a changed body, a wrong secret and a header 10 minutes old are all refused with 400.

Against a running Birr Rail, the Console's **Settings** page sends a real `webhook.test` event to your endpoint.

## Something to look at

`pnpm --filter @birr-rail/api console:seed` (after `pnpm build`) creates a merchant with a pending and a declined payment, and a webhook that could not be delivered. It prints the merchant's API key, to sign in to the Console with.
