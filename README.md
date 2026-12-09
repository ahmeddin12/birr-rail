# Birr Rail

_Pronounced BEER-rail._

Birr Rail is a payment orchestration layer: one API in front of Ethiopian payment providers. A merchant integrates once. Birr Rail creates payments, tracks their state, processes provider webhooks safely, notifies the merchant reliably, and reconciles its records against the provider's.

> **Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never handles card data, and refuses live provider keys. It makes no claim of licensing or regulatory compliance. Live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

## Status

**Phase 7: the SDK, developer docs and demo shop.** Built:

- the payment engine:
  - merchants and API keys, and idempotent payments;
  - provider webhooks processed by a worker;
  - signed outbound webhooks through a transactional outbox;
  - a double-entry ledger enforced by the database, and partial refunds;
  - scheduled jobs (expiry, stuck payments, pending refunds, cleanup), and reconciliation against the provider;
- the Console, a dashboard for merchants;
- `@birr-rail/sdk`, a TypeScript client;
- an OpenAPI reference served at `/docs`, and developer guides;
- a demo shop that takes payments through the SDK.

Not done yet:

- **The SDK is not on npm.** Its first release is by hand; see [RELEASING.md](packages/sdk/RELEASING.md).
- **The quickstart has not had its stranger test:** someone new following it unaided.
- **The Chapa adapter is unconfirmed.** It is written against Chapa's documentation and official SDKs, but not yet tested with a real test account.

See [Roadmap](#roadmap).

## What it is meant to demonstrate

Correctness under failure, each case proven by an automated test against a real Postgres database:

- duplicate API requests (idempotency keys)
- duplicate and out-of-order provider webhooks
- crashes in the middle of an operation
- lost messages (transactional outbox, at-least-once delivery)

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
apps/api            NestJS API and worker (Prisma, Postgres)
apps/dashboard      Birr Rail Console (Next.js)
apps/demo-shop      Demo shop: an example merchant integration using the SDK (Next.js)
packages/shared     The API contract (response types and schemas), zod schemas, money helpers
packages/provider-kit  PaymentProvider interface, Birr Rail Sandbox and Chapa adapters
packages/sdk        @birr-rail/sdk: the TypeScript client
infra/              Docker Compose for local dependencies
docs/               Developer guides and design decisions
```

## Roadmap

0. Setup: monorepo, CI, real-database test harness (done)
1. Foundation: merchants, API keys, payment state machine, error format (done)
2. Create payment, idempotency, Birr Rail Sandbox provider (done)
3. Inbound webhooks and Chapa adapter, test mode (done; Chapa unconfirmed against a test account)
4. Transactional outbox and outbound merchant webhooks (done)
5. Ledger, refunds, expiry, reconciliation (done)
6. Birr Rail Console dashboard (done)
7. SDK, OpenAPI docs, demo shop (built; the first npm release and the stranger test are left)
8. Hardening, load tests and sandbox deployment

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
