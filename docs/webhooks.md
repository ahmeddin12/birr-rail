# Webhooks

> **Sandbox only.** Birr Rail never moves real money. These events describe test payments.

Birr Rail tells your server when a payment or refund changes, by POSTing an event to the URL you set. The customer's browser coming back to your `return_url` proves nothing; the webhook (or `GET /v1/payments/{id}`) is what tells you a payment succeeded.

## Setting your endpoint

Set the URL in the Birr Rail Console under **Settings**, or with `PUT /v1/merchant/webhook-endpoint`:

```sh
curl -X PUT "$BIRRRAIL_API_URL/v1/merchant/webhook-endpoint" \
  -H "Authorization: Bearer $BIRRRAIL_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://shop.example/webhooks/birr-rail"}'
```

The answer includes your signing `secret` the first time, and again only when you send `"rotate_secret": true`. Store it like a password. Rotating ends the old secret at once: deliveries still waiting to be retried are signed with the new one.

Birr Rail sends webhooks only to public addresses. It refuses private, loopback and link-local addresses, and cloud metadata services, so a URL cannot be used to reach inside its network. For development, an API running with `BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS=true` accepts `localhost`; it refuses to start with that setting in production.

To check your endpoint, press **Send test event** in Settings, or call `POST /v1/merchant/webhook-endpoint/test`. You receive a `webhook.test` event.

## What you receive

A `POST` with a JSON body and these headers:

| Header                | Value                                        |
| --------------------- | -------------------------------------------- |
| `Content-Type`        | `application/json`                           |
| `Birr-Rail-Event-Id`  | The event's id, the same as `id` in the body |
| `Birr-Rail-Signature` | `t=<unix seconds>,v1=<signature>`: see below |
| `User-Agent`          | `BirrRail-Webhooks/1.0`                      |

```json
{
  "id": "evt_9c4f2a77-1b5e-4d0c-8a3e-6f1d2b9c0e11",
  "object": "event",
  "type": "payment.succeeded",
  "created_at": "2026-12-05T09:00:00.000Z",
  "data": {
    "object": {
      "id": "0b3f6a52-…",
      "object": "payment",
      "status": "succeeded",
      "amount_minor": 45050,
      "…": "…"
    }
  }
}
```

`data.object` is the payment or refund as it was when the event happened, in the same shape as the API returns it.

| Type                | Sent when                                                                 |
| ------------------- | ------------------------------------------------------------------------- |
| `payment.pending`   | The provider accepted the payment: the customer can pay at `checkout_url` |
| `payment.succeeded` | The customer paid                                                         |
| `payment.failed`    | The provider declined or the payment failed                               |
| `payment.expired`   | Nobody paid before `expires_at`                                           |
| `payment.refunded`  | The whole amount has been refunded                                        |
| `refund.succeeded`  | A refund went through                                                     |
| `refund.failed`     | A refund failed; `failure_code` says why                                  |
| `webhook.test`      | You asked for a test event                                                |

A payment is never announced as `created`: that is where it starts, not a change. Ignore event types you do not handle, and answer them with 2xx too; new types may be added.

## Verifying a delivery

Anyone can POST to your URL, so check every delivery before acting on it. With the SDK it is one call; pass the body **exactly as it arrived**, not parsed JSON:

```js
const event = birrRail.webhooks.constructEvent(
  rawBody,
  request.headers['birr-rail-signature'],
  secret,
);
```

It throws `WebhookSignatureError` when the delivery is not genuine or not fresh: answer those with 400.

Without the SDK, check it yourself:

1. Split the header into `t` (a Unix time in seconds) and `v1` (64 hex digits).
2. Compute HMAC-SHA256, keyed with your secret, over `t`, a `.`, and the raw body bytes. Hex-encode it.
3. Compare it with `v1` in **constant time** (`crypto.timingSafeEqual` in Node). An ordinary `===` leaks, through timing, how much of a forged signature was right.
4. Reject the delivery if `t` is more than 300 seconds from your clock, either way. Without this, someone who captured one delivery could replay it later.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const [, t, v1] = match;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return (
    timingSafeEqual(expected, Buffer.from(v1, 'hex')) && Math.abs(nowSeconds - Number(t)) <= 300
  );
}
```

Most frameworks parse JSON bodies before your code sees them. Get the raw body instead: `express.raw({ type: 'application/json' })` in Express, `await request.text()` in a Next.js route handler, the `rawBody` option in NestJS.

## Answering, and retries

Answer with any 2xx status within 10 seconds, and do slow work afterwards. Anything else (an error status, a timeout, a refused connection) is retried with the same event id, up to 12 attempts in all. The waits double from about 5 seconds up to an hour, with some randomness, so retries span roughly one to two and a half hours. Redirects are not followed.

After the last attempt the event is marked dead. Dead events, and events that waited for an endpoint you had not set, are listed in the Console under **Failed deliveries**, with a **Retry** button. The API equivalent is `POST /v1/outbox/{id}/retry`.

## Duplicates and order

Delivery is **at least once**. If Birr Rail cannot tell whether a delivery arrived (say your server answered just as a timeout hit), it sends it again. So:

- **Dedupe on the event id.** Record each handled id, with a unique constraint, in the same database transaction as the work it triggers. A repeat then changes nothing.
- **Do not trust the order.** A retried older event can arrive after a newer one: `payment.pending` after `payment.succeeded`, for example. Before acting on a payment, read it as it is now with `payments.retrieve` (`GET /v1/payments/{id}`), and act on that.
- **Never move backwards.** Two handlers can read the payment at different moments and finish in either order. A payment's status only ever moves forward: `created`, then `pending`, then one of `succeeded`, `failed` or `expired`, and a `succeeded` payment may become `refunded`. So in the transaction that updates your order, lock the order's row and apply a status only if it is further along than the one you hold. Do not compare timestamps for this: the status order needs no clock.

The [demo shop](../apps/demo-shop/README.md) does all three, in `src/lib/orders.ts` and `src/lib/webhook.ts`.

The Sandbox provider can also send _Birr Rail_ duplicate and out-of-order webhooks ([Testing](testing.md)). Birr Rail absorbs those: a payment changes status once, and you get one event per change.
