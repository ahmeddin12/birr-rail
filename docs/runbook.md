# Runbook

> **Sandbox only.** Birr Rail never moves real money. This page is for whoever runs it: how to tell it is healthy, what happens when part of it fails, and the routine tasks. Setting up a server is in [deploying.md](deploying.md).

## What runs

- **The API** (`dist/main.js`) answers merchants, the Console, the demo shop and providers' webhooks.
- **The worker** (`dist/worker.js`) works through three queues: it processes provider webhooks, delivers events to merchants, and runs the scheduled jobs (expiry, stuck payments, pending refunds, reconciliation, cleanup).
- **Postgres** holds everything, the queues included. Any number of workers can run at once: they claim work with `FOR UPDATE SKIP LOCKED` and leases.

## Is it healthy?

| Check          | What it says                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /health`  | The process is up. Restart it only if this fails.                                                    |
| `GET /ready`   | It can reach Postgres. Take it out of service while this answers `503`.                              |
| `GET /metrics` | Prometheus text, with `Authorization: Bearer <BIRRRAIL_METRICS_TOKEN>`. Off unless the token is set. |

Worth an alert:

- **`/ready` answers `503`** for more than a minute.
- **`birrrail_webhook_processing_lag_seconds` above about 60.** No worker is keeping up with provider webhooks: is one running?
- **`birrrail_outbox_pending` growing for minutes** while `birrrail_delivery_failures_total` does not: the worker is not delivering. If failures grow as well, a merchant's endpoint is failing.
- **`birrrail_outbox_dead` or `birrrail_webhook_events_dead` above 0.** Something was given up on and needs a person (see below).

### Following one payment through the logs

Every log line is JSON, with `request_id` and, once known, `payment_id`. The id travels with the work. A provider's webhook request has an id like `req_…`. The worker logs processing that webhook under the same id, and the delivery to the merchant that it causes is logged under it too. A scheduled job's run has its own id, `job_<name>_<uuid>`, which the events it writes carry on. Merchants see the request id in the `Request-Id` header and in every error body, so a support question can start from it.

## When something fails

Both of these were caused on purpose, under traffic, by [`infra/chaos/run.mjs`](../infra/chaos/run.mjs). The checks after each one are in [`infra/chaos/results/`](../infra/chaos/results).

### The worker stops

_Observed:_ the worker was killed for 2 minutes while 4 orders a second came in.

- The API carried on as if nothing had happened: every request succeeded. Provider webhooks were still accepted and stored.
- The queues grew steadily, to about 460 provider webhooks waiting and 460 merchant events undelivered.
- Restarted, the worker cleared both in about 30 seconds.
- Nothing was lost. All 633 orders' payments succeeded, once each; all 1,266 merchant events were delivered; and every version, history row, event and ledger posting checked out.

_What to do:_ start a worker. It picks up where the queues stand. Events that were mid-delivery when it died are delivered again, with the same event id, which merchants dedupe.

### Postgres stops

_Observed:_ Postgres was stopped for 20 seconds under the same traffic.

- `/ready` answered `503` within a second; `/health` stayed `200`.
- Every request in that window got a `500` with the standard error body and a request id, at once: nothing hung.
- The worker logged its failed polls and carried on. Within about a second of Postgres accepting connections again, both were working normally.
- Nothing was lost or done twice. Clients retried with the same Idempotency-Keys, and all 347 orders ended with one succeeded payment each.
- 8 merchant events arrived twice. They had been delivered just as the database went away, so the delivery could not be recorded, and they were sent again: at least once, by design.

_What to do:_ bring Postgres back; the API and the worker recover by themselves. The API answers `500` (`internal_error`) during the outage. A `503` would say more precisely that it is temporary, and is a possible improvement; clients retry either way.

### A provider stops answering

- **Creating a payment** answers `502 provider_unavailable`. The payment is recorded as `created`, its outcome unknown. The stuck-payments job asks the provider about it once it is older than `BIRRRAIL_STUCK_AFTER_SECONDS` (5 minutes by default), and moves it on accordingly.
- **A lost provider webhook** does no harm. The expiry check asks the provider before expiring a payment, and the hourly reconciliation compares every recent payment with the provider's records.

### Something was given up on

- **A merchant event that is dead** reached its last attempt: 12 attempts, over roughly one to two and a half hours. The merchant can retry it from the Console's **Failed deliveries**, or with `POST /v1/outbox/{id}/retry`.
- **A provider webhook that is dead** failed processing 10 times (`BIRRRAIL_WEBHOOK_MAX_ATTEMPTS`). Its payment is still settled by the expiry check or by reconciliation, which ask the provider directly. Look at its `last_error` for the cause.

### Writes stall

Load tests on Docker Desktop showed Postgres pausing for 5–15 seconds now and then, waiting on its disk ([load-testing.md](load-testing.md)). Requests queue up during a pause and drain after it. On a server with its own disk this should not happen; if `/metrics` shows lag spikes with no change in traffic, look at disk latency first.

## Routine tasks

- **A merchant's API key leaked.** Create a new key first (a merchant must always keep one active), switch to it, then revoke the leaked one in the Console under **API keys**. Revoking also signs out any Console session opened with it.
- **A merchant's webhook secret leaked.** Rotate it in the Console under **Settings**, or with `PUT /v1/merchant/webhook-endpoint` and `"rotate_secret": true`. The old secret stops at once, so the merchant must deploy the new one straight away. Deliveries waiting to be retried are signed with the new one.
- **`BIRRRAIL_WEBHOOK_SIGNING_KEY` leaked.** Every merchant's webhook secret is derived from it, so changing it changes all of them at once, and every merchant must take a new secret. Do it only if it leaked.
- **A new version.** Run the migrations first (`pnpm --filter @birr-rail/api db:deploy`), then restart the worker and the API. The deployment kit does both, in that order, with `docker compose up --detach --build` ([deploying.md](deploying.md#updating)). If the old version keeps serving while the migration runs, read the migration's SQL first: nothing yet checks that each one suits the version before it.
- **Backups.** Nightly, encrypted, to storage off the server, and a restore that has been tried: [deploying.md](deploying.md#backups).

## Running the chaos tests

Build first (`pnpm build`), with Postgres up (`pnpm infra:up`). `postgres-down` stops and restarts the Postgres container, which every local database shares:

```sh
node infra/chaos/run.mjs worker-down     # about 4 minutes
node infra/chaos/run.mjs postgres-down   # about 2.5 minutes
```

Each run starts from a fresh `payments_chaos` database and exits non-zero if any check fails.
