# Idempotency

> **Sandbox only.** Birr Rail never moves real money.

A request to create a payment can fail in a way that leaves you not knowing what happened: the connection drops after Birr Rail created the payment but before you read the answer. Retrying blindly could charge the customer twice. Not retrying could lose the sale. The `Idempotency-Key` header removes the guess: retry with the same key, and you get the first request's result instead of a second payment.

## The rules

Every request that creates something (`POST /v1/payments`, `POST /v1/payments/{id}/refunds`) needs an `Idempotency-Key` header: 1 to 255 visible ASCII characters, no spaces. A UUID works; so does your own id for the operation, such as `order-1042`.

Keys belong to your merchant account: another merchant using the same key does not affect you.

| You send                                          | You get                                                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A new key                                         | The request runs, and its answer is stored under the key                                                       |
| The same key and the same request, after it ended | The stored answer, success or failure, with the header `Idempotent-Replayed: true`. Nothing runs a second time |
| The same key while the first is still running     | `409 idempotency_key_in_use` with `Retry-After: 1`. Wait and retry with the same key                           |
| The same key with a different request             | `422 idempotency_key_reused`. A key names one operation; use a new key for a new one                           |
| No key, or a malformed one                        | `400 idempotency_key_missing` or `idempotency_key_invalid`                                                     |

A request refused for being invalid (`400 validation_failed`, `provider_not_enabled`) is refused before the key is recorded, so you can fix the request and send it again with the same key.

If a request stops part-way through (the server crashed, or failed in a way it did not expect), its outcome is unknown, and the key's answer becomes `500 idempotent_request_interrupted` for good. Do not assume the payment failed: look it up by your reference with `GET /v1/payments?merchant_reference=…` before creating another.

Keys are kept for 24 hours. After that, the same key is a new request. Retries belong within minutes, not days.

## Choosing keys

- **One key per operation, reused on every retry of it.** A new key on a retry is exactly the double charge this exists to prevent.
- **Tie the key to your own record**, such as your order id, rather than generating one in memory. Then a retry after your own process restarts is still the same operation.
- **A new attempt is a new operation.** If a customer's payment was declined and they try again, that is a second payment: use a new key, such as `order-1042-attempt-2`.

## In the SDK

`@birr-rail/sdk` sends a key on every create. Without one from you it makes a UUID per call, and reuses it on each of its own retries after a network error, a timeout, a 5xx, a rate limit or `idempotency_key_in_use`. It never retries a replayed answer or any other 4xx.

```js
await birrRail.payments.create({ amount_minor: 45_050 }, { idempotencyKey: 'order-1042' });
```

When a create still fails with a `ConnectionError` or `ApiError`, the error carries the key it used, as `error.idempotencyKey`. Retry later with it and you are safe either way.
