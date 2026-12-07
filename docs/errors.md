# Errors

> **Sandbox only.** Birr Rail never moves real money.

Every error has the same body:

```json
{
  "error": {
    "type": "invalid_request_error",
    "code": "validation_failed",
    "message": "The request is invalid. See details.issues.",
    "request_id": "0d4c8a5e-…",
    "details": {
      "issues": [{ "path": "amount_minor", "message": "Too small: expected number to be >0" }]
    }
  }
}
```

- **`code`** is stable and meant for your code: branch on it. **`message`** is for people and may change.
- **`request_id`** is also in the `Request-Id` response header. Quote it when you report a problem.
- **`details`** is structured data for some codes, or `null`. It never repeats what you sent.

## Types

The type groups codes by what you can do about them. The SDK throws one error class per type.

| Type                    | HTTP          | SDK class             | What to do                                                  |
| ----------------------- | ------------- | --------------------- | ----------------------------------------------------------- |
| `invalid_request_error` | 400, 409, 413 | `InvalidRequestError` | Fix the request. Retrying it unchanged fails the same way   |
| `authentication_error`  | 401           | `AuthenticationError` | Check the API key                                           |
| `permission_error`      | 403           | `PermissionError`     | Use a credential that may do this                           |
| `not_found_error`       | 404           | `NotFoundError`       | Check the id. Other merchants' objects are not found either |
| `idempotency_error`     | 409, 422      | `IdempotencyError`    | See [Idempotency](idempotency.md)                           |
| `rate_limit_error`      | 429           | `RateLimitError`      | Wait as many seconds as `Retry-After` says; the SDK does    |
| `api_error`             | 5xx           | `ApiError`            | Retry with the same Idempotency-Key; the outcome is unknown |

## Error codes

| Code                             | HTTP | Meaning, and what to do                                                                                                                    |
| -------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `missing_api_key`                | 401  | No `Authorization: Bearer <key>` header                                                                                                    |
| `invalid_api_key`                | 401  | The key is unknown or revoked                                                                                                              |
| `validation_failed`              | 400  | A field is missing, has the wrong type or is out of range. `details.issues` lists each one, by path                                        |
| `bad_request`                    | 400  | The request could not be read at all, such as a body that is not valid JSON                                                                |
| `payload_too_large`              | 413  | The body is too large                                                                                                                      |
| `invalid_cursor`                 | 400  | The `cursor` is not one the API gave you. Start again from the first page                                                                  |
| `idempotency_key_missing`        | 400  | A create needs an `Idempotency-Key` header                                                                                                 |
| `idempotency_key_invalid`        | 400  | The key must be 1 to 255 visible ASCII characters, without spaces                                                                          |
| `idempotency_key_in_use`         | 409  | A request with this key is still running. Wait for `Retry-After` and retry with the same key                                               |
| `rate_limited`                   | 429  | Too many requests: from your address, Console sign-ins from your address, or for your account. `Retry-After` says how many seconds to wait |
| `idempotency_key_reused`         | 422  | This key was used for a different request. Use a new key for a new operation                                                               |
| `idempotent_request_interrupted` | 500  | An earlier request with this key stopped part-way; its outcome is unknown. Look the payment up before creating another                     |
| `provider_not_enabled`           | 400  | This Birr Rail does not offer that provider                                                                                                |
| `provider_unavailable`           | 502  | The provider did not answer. The payment was recorded (`details.payment_id`) and is resolved automatically: check its status               |
| `payment_not_found`              | 404  | No such payment for your account                                                                                                           |
| `payment_not_refundable`         | 409  | Only a succeeded payment can be refunded                                                                                                   |
| `refund_exceeds_remaining`       | 400  | The refund is more than what is left to refund. `details.remaining_minor` says how much is left                                            |
| `webhook_url_rejected`           | 400  | Birr Rail will not send webhooks to that URL, such as a private address. `details.reason` says why                                         |
| `webhook_endpoint_not_found`     | 404  | You have not set a webhook URL yet                                                                                                         |
| `event_not_found`                | 404  | No such webhook event for your account                                                                                                     |
| `event_not_retryable`            | 409  | Only dead or undelivered events can be retried                                                                                             |
| `api_key_not_found`              | 404  | No such API key for your account                                                                                                           |
| `last_active_key`                | 409  | You cannot revoke your only active API key. Create another first                                                                           |
| `too_many_api_keys`              | 409  | At most `details.max_active_keys` active keys. Revoke one first                                                                            |
| `reconciliation_run_not_found`   | 404  | No such reconciliation run                                                                                                                 |
| `not_found`                      | 404  | No such route. Check the method and path                                                                                                   |
| `unauthorized`                   | 401  | Authentication failed in a way without a more specific code                                                                                |
| `internal_error`                 | 500  | Birr Rail failed. Retry; quote `request_id` if it keeps happening                                                                          |
| `not_ready`                      | 503  | From `GET /ready`: the service cannot reach its database                                                                                   |
| `http_<status>`                  | any  | Any other HTTP error, such as `http_405`                                                                                                   |

### Birr Rail Console only

Your code with an API key does not meet these: they are about signing in to the Console.

| Code                       | HTTP | Meaning                                                 |
| -------------------------- | ---- | ------------------------------------------------------- |
| `invalid_session`          | 401  | The Console session expired or was ended. Sign in again |
| `api_key_required`         | 403  | Only an API key can open a Console session              |
| `console_session_required` | 403  | Only a Console session can sign out                     |

### Sent to payment providers, not to you

These answer providers' webhooks to Birr Rail.

| Code                        | HTTP | Meaning                                           |
| --------------------------- | ---- | ------------------------------------------------- |
| `webhook_signature_invalid` | 401  | The provider's signature is missing, old or wrong |
| `webhook_payload_invalid`   | 400  | The body is not an event Birr Rail understands    |
| `webhook_body_unreadable`   | 400  | The body was not sent as `application/json`       |

### For whoever runs Birr Rail

| Code                    | HTTP | Meaning                                                               |
| ----------------------- | ---- | --------------------------------------------------------------------- |
| `invalid_metrics_token` | 401  | `GET /metrics` needs `Authorization: Bearer <BIRRRAIL_METRICS_TOKEN>` |

## Errors the SDK adds

When no answer comes back, there is no error body. The SDK throws a `ConnectionError` with `status` and `requestId` set to `null`:

| Code                  | Class             | Meaning                                                                                   |
| --------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| `timeout`             | `TimeoutError`    | No answer within `timeoutMs`. The outcome is unknown: retry with the same Idempotency-Key |
| `connection_failed`   | `ConnectionError` | The request could not be sent or the connection broke. The outcome is unknown             |
| `unexpected_response` | `ApiError`        | An answer that is not a Birr Rail error body, such as a proxy's error page                |
