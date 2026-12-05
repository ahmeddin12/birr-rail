# Birr Rail

_Pronounced BEER-rail._

Birr Rail is a payment orchestration layer: one API in front of Ethiopian payment providers. A merchant integrates once. Birr Rail creates payments, tracks their state, processes provider webhooks safely, notifies the merchant reliably, and reconciles its records against the provider's.

> **Sandbox only.** Birr Rail is a portfolio project. It never holds or moves real money, never handles card data, and refuses live provider keys. It makes no claim of licensing or regulatory compliance. Live use would need a registered business, approval from each payment provider, and review under the National Bank of Ethiopia's payment directives.

## Status

**Phase 6: the Birr Rail Console.** Built: merchants and API keys, idempotent payments, provider webhooks processed by a worker, signed outbound webhooks through a transactional outbox, a double-entry ledger enforced by the database, partial refunds, scheduled jobs (expiry, stuck payments, pending refunds, cleanup), reconciliation against the provider, and the Console: a dashboard where a merchant signs in with an API key, sees what happened to any payment and why, retries undelivered webhooks, reads reconciliation results and manages keys and the webhook endpoint. The Chapa adapter is written against Chapa's documentation and official SDKs but not yet confirmed with a real test account. Not built yet: the SDK and the demo shop. See [Roadmap](#roadmap).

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
pnpm infra:up                            # Postgres 16 on 127.0.0.1:5440, Redis 7 on 127.0.0.1:6390
cp apps/api/.env.example apps/api/.env   # then set BIRRRAIL_SANDBOX_WEBHOOK_SECRET (see the file)
pnpm test                                # unit tests
pnpm test:e2e                            # e2e tests against the real payments_test database
pnpm dev                                 # API on http://localhost:3000
pnpm dev:worker                          # in a second terminal: processes webhooks
```

Try a payment: create a merchant with `pnpm build && pnpm merchant:create "My Shop"`, create a payment with `POST /v1/payments`, open its `checkout_url` and press Pay. The Sandbox sends a signed webhook, the worker asks the Sandbox for the payment's real status, and `GET /v1/payments/:id` shows `succeeded`. Set `metadata.sandbox_behavior` to `decline`, `duplicate_webhook`, `out_of_order` or `never_confirms` to see the failure cases.

Check it is running: `GET /health` (liveness) and `GET /ready` (database reachable).

Open the Console: copy `apps/dashboard/.env.example` to `apps/dashboard/.env.local` and point `BIRRRAIL_API_URL` at the API, then `pnpm dev` serves it on http://localhost:3100 too. Sign in with an API key. For something to look at, `pnpm --filter @birr-rail/api console:seed` creates a merchant with a declined payment whose webhook could not be delivered, and prints its key.

The `payments_test` database is created by an init script that only runs on an empty volume. If Postgres was started before that script existed, reset local data with `docker compose -f infra/docker-compose.yml down -v`. This deletes all local data.

## Commands

| Command                                         | What it does                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `pnpm dev`                                      | Run the API in watch mode                                             |
| `pnpm dev:worker`                               | Run the webhook worker; restarts when `pnpm dev` rebuilds             |
| `pnpm build`                                    | Build all packages                                                    |
| `pnpm lint`                                     | ESLint with type-aware rules                                          |
| `pnpm typecheck`                                | TypeScript in strict mode, no emit                                    |
| `pnpm test`                                     | Unit tests (Vitest)                                                   |
| `pnpm test:e2e`                                 | End-to-end tests (Vitest + Supertest, real Postgres)                  |
| `pnpm --filter @birr-rail/dashboard test:smoke` | Console smoke test in a real browser (Playwright), after `pnpm build` |
| `pnpm format`                                   | Format with Prettier (`format:check` in CI)                           |
| `pnpm infra:up`                                 | Start Postgres and Redis and wait until they are healthy              |
| `pnpm infra:down`                               | Stop them (data is kept in Docker volumes)                            |

## Repository layout

```
apps/api            NestJS API and worker (Prisma, Postgres)
apps/dashboard      Birr Rail Console (Next.js)
apps/demo-shop      Example merchant integration, planned
packages/shared     Shared types, zod schemas, money helpers
packages/provider-kit  PaymentProvider interface, Birr Rail Sandbox and Chapa adapters
packages/sdk        @birr-rail/sdk, planned
infra/              Docker Compose for local dependencies
docs/               Decisions, architecture and runbook
```

## Roadmap

0. Setup: monorepo, CI, real-database test harness (done)
1. Foundation: merchants, API keys, payment state machine, error format (done)
2. Create payment, idempotency, Birr Rail Sandbox provider (done)
3. Inbound webhooks and Chapa adapter, test mode (done; Chapa unconfirmed against a test account)
4. Transactional outbox and outbound merchant webhooks (done)
5. Ledger, refunds, expiry, reconciliation (done)
6. Birr Rail Console dashboard (done)
7. SDK, OpenAPI docs, demo shop
8. Hardening, load tests and sandbox deployment

## Docs

- [Developer docs](docs/README.md): a [quickstart](docs/quickstart.md), then [webhooks](docs/webhooks.md), [idempotency](docs/idempotency.md), [error codes](docs/errors.md) and [testing with the Sandbox](docs/testing.md)
- API reference: a running API serves it at `/docs`, and the OpenAPI document at `/docs/openapi.json`
- [packages/sdk](packages/sdk/README.md): the TypeScript client
- [docs/DECISIONS.md](docs/DECISIONS.md): design decisions with options and trade-offs
