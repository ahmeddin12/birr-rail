# Changelog

This package follows [Semantic Versioning](https://semver.org). Until 1.0.0, a minor version may change the API.

## 0.1.0 (unreleased)

First release.

- `new Client({ apiKey, baseUrl, timeoutMs, maxRetries })`, with `payments.create`, `payments.retrieve`, `payments.list` and `refunds.create`.
- One Idempotency-Key per create, reused on every retry.
- Typed errors carrying the HTTP status, error code, request id and Idempotency-Key, including `RateLimitError`.
- `webhooks.constructEvent` to verify deliveries, and `generateTestHeader` to sign test deliveries.
