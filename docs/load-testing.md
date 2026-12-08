# Load testing

> **Sandbox only.** Birr Rail never moves real money; these tests drive its Sandbox provider.

Two scenarios, run with [k6](https://k6.io) against the built API and worker on a fresh database. After each run, the harness checks in the database that the load broke nothing, not only that requests were answered. The raw k6 summaries and printouts are in [`infra/load/results/`](../infra/load/results).

## Results

**Scenario A: steady payment creation, 10% of requests retrying an earlier key** (5 minutes at 30 a second, after a 30-second warm-up):

| Median | p95   | p99    | Max    | Errors     | API CPU per request |
| ------ | ----- | ------ | ------ | ---------- | ------------------- |
| 33 ms  | 84 ms | 255 ms | 666 ms | 0 of 9,001 | 9.9 ms              |

All 8,347 payments came from exactly one Idempotency-Key each: no retry created a second payment. Every retry got back the payment its first request created (18,604 of 18,604 checks).

**Scenario B: a burst of 1,000 signed provider webhooks** (800 distinct, 200 duplicates, sent by 50 clients at once):

| Delivery median | p95    | p99    | Max    | Errors     | Worker finished               |
| --------------- | ------ | ------ | ------ | ---------- | ----------------------------- |
| 214 ms          | 323 ms | 360 ms | 410 ms | 0 of 1,000 | 6.6 s after the last delivery |

Each distinct event named a payment the customer had paid. The worker had to verify it with the provider, move the payment, and write the history, the merchant's event and the ledger posting. Afterwards: 800 events stored (duplicates once), 800 processed, 200 of 200 payments succeeded, 200 announcements, 200 ledger captures.

**The machine:** a laptop with an Intel Core i5-8350U (4 cores, 8 threads, 1.7 GHz) and 16 GB of RAM, on mains power. It runs Windows 11 with Node 24.18. Postgres 16 runs in Docker Desktop (a WSL 2 virtual machine with 8 CPUs and 7.7 GB), and so does k6. The API, the worker, Postgres and k6 share the laptop, with a browser and an editor open: these are not server numbers.

## Finding the bottleneck

### First, the harness's own bugs

The database checks caught three mistakes in the harness before any number was trusted:

- **The harness choked the API.** It started k6 synchronously, which froze the harness while k6 ran, so nothing read the API's log output. When the pipe filled, the API blocked on its own log writes. The first runs measured that. The logs now go straight to files the processes hold themselves.
- **The burst sent 20 events, not 800.** k6's `__ITER` counts each virtual user's iterations, so 50 users sending 20 each produced ids 0 to 19, fifty times over. Birr Rail did the right thing: it stored each distinct event once and moved 20 payments. The check said so. The script now numbers iterations across the whole test.
- **"No double payments" was counted from what clients saw.** A client that times out never learns of a payment the server made. The check now counts on the server: every payment must be named by exactly one key's stored answer.

A run started at full rate on a cold process also piled up a queue it took about 17 seconds to work off, so each run now warms up at 10 a second for 30 seconds first.

### Where the time went

- **A CPU profile of the API at 50 a second** (`infra/load/run.mjs --profile`). The API's one thread was about 75% busy. Prisma's client took about a third of that, spread across its query interpreter: a cost per Prisma call, not one slow query. Writing log lines took about 6%.
- **The latency over time** showed most seconds at a 30–60 ms median, with episodes of 5–15 seconds at 1–2 s. Something stalled, then the queue drained.
- **Sampling Postgres during a stall** answered it. Outside the episodes no session waited on anything. During each one, the active sessions waited on `WALSync` (I/O) and `WALWrite`, the write-ahead log waiting for the disk. Here the disk is Docker Desktop's virtual disk on Windows.
- **A diagnostic run** with `synchronous_commit = off`, where commits stop waiting for the disk, changed nothing (median 146 ms, p95 1.47 s). So it is not the cost of each commit's flush. The virtual disk itself stops accepting writes now and then, and everything waiting on the log waits with it. A Linux server's own disk does not have that layer.

### What was changed, and what it did

Two changes, measured one at a time, each in a 90-second run at 30 a second:

1. **Fewer statements per payment.** A status change wrote the payment row with one statement, then wrote or read it again through Prisma, and creating a payment read it once more at the end. Now one `UPDATE … RETURNING` writes the change and returns the row, which the create returns as it is. A test compares that row with a fresh read, so a column added later cannot go missing.
2. **Log lines written without blocking.** pino writes asynchronously, in order, and flushes whatever is left when the process exits.

| 30 a second                 | Before  | Fewer statements | Plus async logs |
| --------------------------- | ------- | ---------------- | --------------- |
| Median                      | 42.7 ms | 32.7 ms          | 31.0 ms         |
| p95                         | 115 ms  | 79 ms            | 81 ms           |
| p99                         | 464 ms  | 221 ms           | 289 ms          |
| API CPU per request         | 13.0 ms | 11.4 ms          | 10.4 ms         |
| Row updates per payment     | 4.98    | 3.99             | 3.98            |
| Write-ahead log per payment | 6.3 kB  | 6.3 kB           | 6.4 kB          |

- **The statement cut did most of the work:** 12% less CPU per request, and a lower median, p95 and p99.
- **Asynchronous logging took off another 9% of CPU;** its latency differences are within this laptop's noise.
- **The write-ahead log did not shrink.** The removed write was small next to the rest. So this did not touch the disk stalls; it made each request cheaper while it waits.

### At 50 a second

The API keeps up with 50 a second, with almost nothing dropped. But the disk stalls then pile up long queues:

| 50 a second            | Median | p95    | p99    |
| ---------------------- | ------ | ------ | ------ |
| Before                 | 175 ms | 1.33 s | 2.39 s |
| Fewer statements       | 141 ms | 1.48 s | 1.91 s |
| Same code, another run | 57 ms  | 2.04 s | 2.57 s |

The last two rows run the same code and differ more than the first two. At this rate, results depend on when the virtual disk stalls more than on the code. On this machine, 30 a second is the rate the system holds steadily.

## What would help next

- **Run on Linux, with its own disk**, as the deployment will. That removes the layer the stalls come from; the numbers should be measured again there.
- **More API processes.** One Node process uses one core. At about 10 ms of CPU per request, one process tops out near 100 a second even with a perfect disk; a second process roughly doubles that. Rate limits are kept per process ([security.md](security.md)), so several processes would need a shared store for them.
- **Fewer commits per payment.** Creating a payment commits five times: claiming the key, inserting the payment, the Sandbox's own record, the status change, and storing the answer. The Sandbox's commit is an artifact of the Sandbox sharing the database; a real provider is a network call. Folding the stored answer into the status change's transaction would save one commit. That changes how idempotency stores its answers, so it is a design change, not a tweak.

## Running it

Build first (`pnpm build`), with Postgres up (`pnpm infra:up`) and Docker available for k6:

```sh
node infra/load/run.mjs payments --rate 30 --duration 5m   # scenario A
node infra/load/run.mjs webhooks                           # scenario B
node infra/load/run.mjs payments --rate 50 --duration 90s --profile   # with a CPU profile
node infra/load/top-functions.mjs infra/load/results/<label>-api.cpuprofile
```

Each run starts from a fresh `payments_load` database. It is kept afterwards, so a failed check can be looked into, and the next run replaces it. A laptop on battery throttles its CPU, and one that sleeps mid-run invalidates it: run on mains power, and keep it awake.
