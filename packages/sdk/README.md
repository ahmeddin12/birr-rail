# @birr-rail/sdk

The TypeScript client for [Birr Rail](https://github.com/ahmeddin12/birr-rail), a sandbox payment orchestration layer for Ethiopian payment providers.

> **Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never handles card data, and refuses live provider keys. It makes no claim of licensing or regulatory compliance. Live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

- No dependencies. Node.js 22 or later, ESM or CommonJS, with types.
- Retries safely: every create carries one Idempotency-Key, reused on each retry, so a retry can never charge twice.
- Verifies webhooks: signature, freshness and shape, in one call.

## Install

```sh
npm install @birr-rail/sdk
```

## Create a payment

Amounts are integers in santim (1 birr = 100 santim), never decimals.

<!-- example:start -->

```js
import { Client } from '@birr-rail/sdk';

const birrRail = new Client({
  apiKey: process.env.BIRRRAIL_API_KEY, // brk_test_…, from your Birr Rail Console
  baseUrl: process.env.BIRRRAIL_API_URL, // e.g. http://localhost:3000
});

const payment = await birrRail.payments.create(
  {
    amount_minor: 45_050, // 450.50 birr
    merchant_reference: 'order-1042',
    return_url: 'https://shop.example/orders/1042',
  },
  { idempotencyKey: 'order-1042' },
);

console.log(payment.id, payment.status);
console.log('Send the customer to', payment.checkout_url);
```

<!-- example:end -->

Redirect the customer to `checkout_url`. When they finish, the provider sends them back to your `return_url`, and Birr Rail tells your server the outcome with a webhook.

Keep the API key on your server. It must never reach a browser.

## Handle webhooks

Birr Rail signs every delivery. Verify it with `constructEvent`, passing the **raw** body exactly as it arrived: the signature covers the bytes, and parsed-then-re-serialized JSON will not match.

```js
import express from 'express';
import { Client, WebhookSignatureError } from '@birr-rail/sdk';

const birrRail = new Client({
  apiKey: process.env.BIRRRAIL_API_KEY,
  baseUrl: process.env.BIRRRAIL_API_URL,
});
const app = express();

app.post('/webhooks/birr-rail', express.raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    event = birrRail.webhooks.constructEvent(
      req.body,
      req.headers['birr-rail-signature'],
      process.env.BIRRRAIL_WEBHOOK_SECRET,
    );
  } catch (error) {
    if (error instanceof WebhookSignatureError) return res.status(400).end();
    throw error;
  }

  if (await alreadyHandled(event.id)) return res.status(200).end(); // a redelivery

  if (event.type.startsWith('payment.')) {
    // The event may be older than another one you already handled: read the payment as it is now.
    const payment = await birrRail.payments.retrieve(event.data.object.id);
    await updateOrder(payment.merchant_reference, payment.status);
  }
  await markHandled(event.id);
  res.status(200).end();
});
```

In a Next.js route handler, the raw body is `await request.text()`.

What to know about deliveries:

- **At least once.** The same event can arrive more than once. Dedupe on `event.id`, which never changes between deliveries.
- **Not in order.** A retried older event can arrive after a newer one. Act on the payment as it is now (`payments.retrieve`), not on the copy in the event.
- **Answer 2xx quickly.** Anything else, or no answer within 10 seconds, is retried later with backoff, and eventually given up on. Your Birr Rail Console lists failed deliveries and can retry them.
- **Fresh only.** `constructEvent` refuses deliveries signed more than 300 seconds from your clock, either way, so a captured delivery cannot be replayed later.

Event types: `payment.pending`, `payment.succeeded`, `payment.failed`, `payment.expired`, `payment.refunded`, `refund.succeeded`, `refund.failed` and `webhook.test`. Narrowing on `event.type` narrows `event.data.object` in TypeScript.

## Retries and idempotency

The SDK retries network errors, timeouts, 5xx answers, rate limits and a busy Idempotency-Key, up to `maxRetries` times (default 2) with backoff, always with the same key. It never retries an answer the API replayed for that key, or any other 4xx.

Without an `idempotencyKey`, each `create` call makes a new one. Pass your own, such as your order id, and a retry after your own process restarts is safe too.

If a create still fails with a `ConnectionError` or an `ApiError`, its outcome is unknown: it may have gone through. Retry later with `error.idempotencyKey`: you get the first result back, never a second payment.

## Errors

Every error is a `BirrRailError` with `status`, `type`, `code`, `message`, `requestId`, `details` and `idempotencyKey`. Branch on `code`; quote `requestId` when you report a problem.

| Class                 | When                                                                |
| --------------------- | ------------------------------------------------------------------- |
| `InvalidRequestError` | A missing or invalid field, an unknown provider, a bad cursor       |
| `AuthenticationError` | The API key is missing, wrong or revoked                            |
| `PermissionError`     | The key is valid but may not do this                                |
| `NotFoundError`       | No such object for your merchant account                            |
| `IdempotencyError`    | The key was used with a different request, or is still in use       |
| `RateLimitError`      | Too many requests, even after the SDK waited and retried: slow down |
| `ApiError`            | The API failed; the outcome of a create is unknown                  |
| `ConnectionError`     | No answer: the network failed. `TimeoutError` when it took too long |

## More

```js
// One page of payments, newest first, and the next
const page = await birrRail.payments.list({ status: 'failed', limit: 50 });
const next = page.has_more ? await birrRail.payments.list({ cursor: page.next_cursor }) : null;

// Refund part of a succeeded payment; refund.succeeded or refund.failed follows as a webhook
await birrRail.refunds.create({
  payment_id: payment.id,
  amount_minor: 10_000,
  reason: 'One item returned',
});

// Sign a fake delivery to test your own webhook handler
import { generateTestHeader } from '@birr-rail/sdk';
const header = generateTestHeader(rawBody, 'your-test-secret');
```

On the Sandbox provider, `metadata.sandbox_behavior` picks what happens: `succeed` (the default), `decline`, `unavailable`, `slow`, `duplicate_webhook`, `out_of_order` or `never_confirms`.

## License

MIT
