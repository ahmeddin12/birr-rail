# Birr Rail developer docs

> **Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never handles card data, and refuses live provider keys. It makes no claim of licensing or regulatory compliance. Live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

Start with the quickstart. The other pages explain what it glosses over.

| Page                          | What it covers                                                           |
| ----------------------------- | ------------------------------------------------------------------------ |
| [Quickstart](quickstart.md)   | From nothing to a paid test payment and a verified webhook, in 5 steps   |
| [Webhooks](webhooks.md)       | What your endpoint receives, verifying it, retries, duplicates and order |
| [Idempotency](idempotency.md) | Retrying safely: what the Idempotency-Key promises                       |
| [Errors](errors.md)           | The error body, and every error code with what to do about it            |
| [Testing](testing.md)         | Making the Sandbox provider succeed, decline, fail and misbehave         |

The full HTTP reference is generated from the code: a running API serves it at `/docs`, and the raw OpenAPI document at `/docs/openapi.json`. The TypeScript client is [`@birr-rail/sdk`](../packages/sdk/README.md).

How the sandbox is secured, item by item with the tests that prove it: [security.md](security.md). How it holds up under load, and how the bottleneck was found: [load-testing.md](load-testing.md). Running it, and what happens when part of it fails: [runbook.md](runbook.md). Putting it on a server, with backups: [deploying.md](deploying.md). Design decisions and their trade-offs are in [DECISIONS.md](DECISIONS.md).
