# Birr Rail

_Pronounced BEER-rail._

Birr Rail is a payment orchestration layer: one API in front of Ethiopian payment providers. A merchant integrates once. Birr Rail creates payments, tracks their state, processes provider webhooks safely, notifies the merchant reliably, keeps a double-entry ledger, and reconciles its records against the provider's.

> **Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never handles card data, and refuses live provider keys. It makes no claim of licensing or regulatory compliance. Live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

![How a payment moves through Birr Rail: the shop creates a payment through the API, the customer pays at the provider, the provider's webhook is stored once, a worker verifies it and records the change in one transaction, then delivers a signed webhook to the shop](docs/images/architecture.svg)

## The problem

Taking a payment is one API call. Taking it correctly while networks, providers and servers fail is the hard part. Three things that happen in real life:

**A customer taps Pay twice on a slow connection.** Two identical requests arrive at the same moment, and without protection the customer is charged twice. Every request to create a payment carries an `Idempotency-Key`. The first request claims the key with a unique constraint in the database, and every other request with that key gets the first one's answer. _Proven by_ 50 identical requests sent at once, in 20 rounds: one payment and one call to the provider, every round.

**The provider sends the same "paid" message three times, or out of order.** Without protection, an order is counted three times, or a late "failed" undoes a success. Birr Rail checks each provider webhook's signature, stores it once and answers straight away. A worker then asks the provider for the payment's real status before changing anything, and the state machine refuses to move a payment backwards. _Proven by_ the Sandbox provider's `duplicate_webhook` mode (three identical deliveries: one stored event, one status change) and a test where a failure arrives after the success and changes nothing.

**The server crashes after marking a payment paid, before telling the shop.** The customer has paid and the shop never hears of it. Birr Rail writes the status change and the event for the merchant in the same database transaction (a transactional outbox). A worker delivers events until the merchant's endpoint accepts them. _Proven by_ a transaction rolled back after the status change, which leaves neither the change nor its event, and a worker that dies before sending, whose event another worker takes once its lease runs out.

And when a provider's message never arrives at all, an hourly reconciliation compares the last day's payments with the provider's records, and moves "pending here, paid there" on through the same state machine.

## How it fits together

- **The API** ([`apps/api`](apps/api), NestJS) takes payments and refunds, receives provider webhooks, serves the Sandbox's checkout page and the Console's data, and documents itself at `/docs` (OpenAPI).
- **The worker** (the same codebase, a second process) processes provider webhooks, delivers merchants' webhooks, and runs the scheduled jobs: expiry, stuck payments, pending refunds, reconciliation, cleanup. Several can run side by side.
- **Postgres 16** holds everything durable, both queues included. Workers claim work with `FOR UPDATE SKIP LOCKED` and leases.
- **The providers** ([`packages/provider-kit`](packages/provider-kit)): the Birr Rail Sandbox, which can decline, duplicate, reorder or never confirm on demand, and Chapa in test mode.
- **The Birr Rail Console** ([`apps/dashboard`](apps/dashboard), Next.js): merchants see each payment's timeline, manage API keys and retry failed deliveries.
- **[`@birr-rail/sdk`](packages/sdk)**: the TypeScript client, with typed errors, retries that reuse one Idempotency-Key, and webhook verification.
- **The demo shop** ([`apps/demo-shop`](apps/demo-shop)): a merchant built on the SDK alone.

## Key decisions

- **Idempotency on a unique constraint, with the provider call outside any transaction.** The database settles a race between two requests, not application code. The call to the provider happens between two short transactions, so a slow provider never keeps a transaction open. If a request dies half-way, its key's lease runs out and the next retry gets one final "interrupted" answer, never a second payment.
- **Postgres as the queue.** Provider webhooks and merchants' events are rows. A status change and the event announcing it are written in one transaction, so there is no second system to fall out of step with. The cost is polling, and a lower ceiling than a dedicated broker; the load tests show where it stands.
- **At-least-once delivery, on purpose.** Exactly-once delivery across a network is not possible: a merchant can process an event and its answer can be lost. Events are retried with backoff, 12 attempts over one to two and a half hours, and each keeps one id, which merchants use to ignore repeats (the demo shop shows how).
- **A webhook's body is never trusted.** Its signature is checked over the raw bytes, in constant time. What the worker acts on is the status the provider gives when asked.
- **A ledger the database keeps balanced.** Double entry and append-only. A deferred constraint trigger refuses any posting that does not sum to zero. Money is an integer number of santim everywhere; there is no floating point.
- **Sandbox only, enforced in code.** A live provider key stops the API at startup, and API keys exist only as `brk_test_`.

Each decision, with the options considered and the trade-offs accepted: [docs/DECISIONS.md](docs/DECISIONS.md).

## How it was proven

Every claim above is a test against a real Postgres database, not a mock: 735 end-to-end tests and 656 unit tests run on every push. Most concurrency tests run 20 rounds, because a race can pass once by luck. The key tests were also checked by breaking the code on purpose, and a test was added wherever a break went unnoticed.

| Situation                                                 | Result                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The same request 50 times at once                         | One payment and one provider call, in each of 20 rounds                                        |
| 10 workers claiming the same provider webhook             | Claimed by exactly one, in each of 20 rounds                                                   |
| A crash between the status change and the commit          | Nothing half-written: no status change without its event                                       |
| 200 random operations on payments and refunds             | The ledger balanced, and agreeing with payments and refunds, after every operation             |
| 30 payments a second for 5 minutes, 10% of them retries   | Median 33 ms, p95 84 ms, no errors in 9,001 requests; every payment created by exactly one key |
| 1,000 provider webhooks at once, 200 of them duplicates   | 800 stored, 200 payments moved once each; the worker finished 6.6 s after the last delivery    |
| The worker killed for 2 minutes, under traffic            | The API carried on; about 460 waiting webhooks cleared in 30 s after the restart; nothing lost |
| Postgres stopped for 20 seconds, under traffic            | Clean errors at once and `/ready` down; recovered within a second; no order paid twice         |
| A backup restored and swapped in, on the production setup | Every table and the schema identical to the backup; the API served the restored data           |

The load tests also found the bottleneck: every status change wrote and re-read the payment row with statements it did not need. At 30 a second, cutting them took CPU per request from 13.0 to 11.4 ms and p95 latency from 115 to 79 ms; writing logs asynchronously then took CPU to 10.4 ms. These numbers come from a laptop, not a server; the method and the raw results are in [docs/load-testing.md](docs/load-testing.md). The chaos tests are in [docs/runbook.md](docs/runbook.md), the restore in [docs/deploying.md](docs/deploying.md#what-has-been-verified), and each security requirement with its test in [docs/security.md](docs/security.md).

## Status

All eight phases are built: the payment engine, webhooks both ways, the ledger, refunds and reconciliation, the Console, the SDK and docs, the demo shop, and the hardening (observability, security, load and chaos tests, a deployment kit with backups). Not done yet:

- **No public sandbox yet.** The deployment kit is ready and was verified on a laptop ([docs/deploying.md](docs/deploying.md)). It has not yet run on a server, for a week, untouched.
- **The SDK is not on npm.** Its first release is by hand; see [RELEASING.md](packages/sdk/RELEASING.md).
- **The quickstart has not had its stranger test:** someone new following it unaided.
- **The Chapa adapter is unconfirmed.** It is written against Chapa's documentation and official SDKs, but not yet tested with a real test account.

## Quick start

Requirements: Node 24, pnpm 11, Docker.

```sh
pnpm install
pnpm infra:up                            # Postgres 16 on 127.0.0.1:5440
cp apps/api/.env.example apps/api/.env   # then fill in the two required secrets: the file shows how
pnpm --filter @birr-rail/api db:deploy   # create the tables
pnpm test                                # unit tests
pnpm test:e2e                            # e2e tests against the real payments_test database
pnpm dev                                 # API on :3000, Console on :3100, demo shop on :3200
pnpm dev:worker                          # in a second terminal: processes and delivers webhooks
```

Try a payment: create a merchant with `pnpm build && pnpm merchant:create "My Shop"`, create a payment with `POST /v1/payments`, open its `checkout_url` and press Pay. The Sandbox sends a signed webhook, the worker asks the Sandbox for the payment's real status, and `GET /v1/payments/:id` shows `succeeded`. Set `metadata.sandbox_behavior` to `decline`, `duplicate_webhook`, `out_of_order` or `never_confirms` to see the failure cases. The [quickstart](docs/quickstart.md) does the same with the SDK, through to a verified webhook.

Check it is running: `GET /health` (liveness) and `GET /ready` (database reachable). The API reference is at http://localhost:3000/docs.

Open the Console: copy `apps/dashboard/.env.example` to `apps/dashboard/.env.local` and point `BIRRRAIL_API_URL` at the API. `pnpm dev` serves it on http://localhost:3100. Sign in with an API key. For something to look at, `pnpm --filter @birr-rail/api console:seed` creates a merchant with a declined payment whose webhook could not be delivered, and prints its key.

Open the demo shop: [apps/demo-shop/README.md](apps/demo-shop/README.md) sets it up in four commands. Buy something with a misbehaving provider and watch what Birr Rail tells the shop.

The `payments_test` database is created by an init script that only runs on an empty volume. If Postgres was started before that script existed, reset local data with `docker compose -f infra/docker-compose.yml down -v`. This deletes all local data.

## Links

- **Live sandbox:** not yet. The demo shop and the docs will be public once it runs on a server ([docs/deploying.md](docs/deploying.md)).
- **Developer docs:** [docs/README.md](docs/README.md). The API reference is generated from the code and served at `/docs` by a running API.
- **SDK:** [packages/sdk](packages/sdk/README.md); on npm as `@birr-rail/sdk` after its first release.

## What live use would require

Birr Rail makes no claim of licensing or compliance. Taking real payments would need, at least:

- a registered business, and approval from each payment provider to take payments through it;
- review under the National Bank of Ethiopia's payment directives, which change often;
- hardening a sandbox does not need: secrets in a managed store, Postgres with replicas and point-in-time recovery, alerting, deploys without downtime, rate limits shared between API processes, and an outside security review.

## Future work

Left out on purpose: fees and splits, payouts, subscriptions, more providers, multi-currency, fraud scoring and KYC. Card data and real money stay out of this project for good.

## Commands

| Command                                         | What it does                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                                      | Run the API, Console and demo shop in watch mode                      |
| `pnpm dev:worker`                               | Run the webhook worker; restarts when `pnpm dev` rebuilds             |
| `pnpm build`                                    | Build all packages                                                    |
| `pnpm lint`                                     | ESLint with type-aware rules                                          |
| `pnpm typecheck`                                | TypeScript in strict mode, no emit                                    |
| `pnpm test`                                     | Unit tests (Vitest)                                                   |
| `pnpm test:e2e`                                 | End-to-end tests (Vitest + Supertest, real Postgres)                  |
| `pnpm --filter @birr-rail/dashboard test:smoke` | Console smoke test in a real browser (Playwright), after `pnpm build` |
| `pnpm --filter @birr-rail/demo-shop test:smoke` | Demo shop smoke test: buy, pay, real webhooks; after `pnpm build`     |
| `pnpm format`                                   | Format with Prettier (`format:check` in CI)                           |
| `pnpm infra:up`                                 | Start Postgres and wait until it is healthy                           |
| `pnpm infra:down`                               | Stop it (data is kept in a Docker volume)                             |

## Repository layout

```
apps/api               NestJS API and worker (Prisma, Postgres)
apps/dashboard         Birr Rail Console (Next.js)
apps/demo-shop         Demo shop: an example merchant integration using the SDK (Next.js)
packages/shared        The API contract (response types and schemas), zod schemas, money helpers
packages/provider-kit  PaymentProvider interface, Birr Rail Sandbox and Chapa adapters
packages/sdk           @birr-rail/sdk: the TypeScript client
infra/                 Postgres for development; load tests (load/), chaos tests (chaos/)
infra/deploy           The deployment kit: images, Compose with Caddy, backups
docs/                  Developer guides, the security checklist, the runbook, design decisions
```

## Docs

- [Developer docs](docs/README.md): a [quickstart](docs/quickstart.md), then [webhooks](docs/webhooks.md), [idempotency](docs/idempotency.md), [error codes](docs/errors.md) and [testing with the Sandbox](docs/testing.md)
- API reference: a running API serves it at `/docs`, and the OpenAPI document at `/docs/openapi.json`
- [packages/sdk](packages/sdk/README.md): the TypeScript client, and [how it is released](packages/sdk/RELEASING.md)
- [apps/demo-shop](apps/demo-shop/README.md): the demo shop
- [docs/security.md](docs/security.md): the security checklist, item by item, with the tests that prove it
- [docs/load-testing.md](docs/load-testing.md): load test results, and how the bottleneck was found and fixed
- [docs/runbook.md](docs/runbook.md): running it, what happens when the worker or Postgres fails, routine tasks
- [docs/deploying.md](docs/deploying.md): a public sandbox on one server with Docker Compose and Caddy, nightly backups, restoring
- [docs/DECISIONS.md](docs/DECISIONS.md): design decisions with options and trade-offs
