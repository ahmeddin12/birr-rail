// Chaos tests: break part of Birr Rail while orders flow through it, then check from the database
// that nothing was lost and nothing happened twice. Build first (pnpm build); Postgres must be up
// (pnpm infra:up), and the postgres scenario stops and restarts its container.
//
//   node infra/chaos/run.mjs worker-down     the worker is killed for 2 minutes
//   node infra/chaos/run.mjs postgres-down   Postgres is stopped for 20 seconds
//
// Each order: create a payment (the SDK, with the order's Idempotency-Key), pay at the Sandbox
// checkout, and deliver the provider's signed webhook, every fifth one twice. A local server
// plays the merchant's webhook endpoint and verifies every delivery's signature.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  Client,
  WEBHOOK_SIGNATURE_HEADER,
  constructEvent,
} from '../../packages/sdk/dist/index.mjs';
import {
  API_DIR,
  POSTGRES_CONTAINER,
  ROOT,
  appEnv,
  freshDatabase,
  sql as sqlIn,
  startProcess,
  waitForHealth,
} from '../harness.mjs';
import { createHmac } from 'node:crypto';

const scenario = process.argv[2];
if (scenario !== 'worker-down' && scenario !== 'postgres-down') {
  console.error('Usage: node infra/chaos/run.mjs worker-down|postgres-down');
  process.exit(1);
}
const DATABASE = 'payments_chaos';
const PORT = 3960;
const RESULTS = join(ROOT, 'infra/chaos/results');
const ORDERS_PER_SECOND = 4;
mkdirSync(RESULTS, { recursive: true });

const report = [];
const say = (line) => {
  console.log(line);
  report.push(line);
};
const started = Date.now();
const at = () => `${((Date.now() - started) / 1000).toFixed(0).padStart(4)} s`;
const sql = (statement) => sqlIn(statement, DATABASE);

// The merchant's webhook endpoint.
const deliveries = [];
let badSignatures = 0;
let secret = '';
const receiver = createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    try {
      const event = constructEvent(
        Buffer.concat(chunks),
        request.headers[WEBHOOK_SIGNATURE_HEADER],
        secret,
      );
      deliveries.push(event.id);
      response.writeHead(200).end();
    } catch {
      badSignatures += 1;
      response.writeHead(400).end();
    }
  });
});
await new Promise((done) => receiver.listen(0, '127.0.0.1', done));
const receiverUrl = `http://127.0.0.1:${receiver.address().port}/hooks`;

const env = appEnv({
  database: DATABASE,
  port: PORT,
  nodeEnv: 'test',
  overrides: {
    // The merchant's endpoint is this machine.
    BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true',
    // So a payment left half-created by an outage is resolved within the run.
    BIRRRAIL_STUCK_AFTER_SECONDS: '60',
  },
});
freshDatabase(DATABASE, env);
const seeded = JSON.parse(
  execFileSync(process.execPath, ['dist/cli/seed-demo-shop.js', receiverUrl, '--json'], {
    cwd: API_DIR,
    env,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .at(-1),
);
secret = seeded.webhook_secret;

const log = (name) => join(RESULTS, `${scenario}-${name}.log`);
let worker = startProcess('dist/worker.js', log('worker'), env);
const api = startProcess('dist/main.js', log('api'), env);
await waitForHealth(PORT);
const base = `http://127.0.0.1:${PORT}`;
const birrRail = new Client({ apiKey: seeded.api_key, baseUrl: base, timeoutMs: 10_000 });

// What the clients saw, second by second.
const outcomes = new Map();
const note = (what) => {
  const second = Math.floor((Date.now() - started) / 1000);
  const counts = outcomes.get(second) ?? new Map();
  counts.set(what, (counts.get(what) ?? 0) + 1);
  outcomes.set(second, counts);
};

/** Retries a request until it answers `expected`, as a client with a queue of work would. */
async function until(expected, send) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await send();
      note(String(response.status));
      if (response.status === expected) return response;
      if (response.status === 404) return response;
    } catch {
      note('no answer');
    }
    await sleep(1_000);
  }
  throw new Error('Gave up after two minutes');
}

const sandboxWebhook = (paymentId, eventId) => {
  const body = JSON.stringify({
    id: eventId,
    type: 'charge.succeeded',
    created_at: new Date().toISOString(),
    data: { tx_ref: paymentId, status: 'succeeded' },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac('sha256', env.BIRRRAIL_SANDBOX_WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return fetch(`${base}/v1/webhooks/sandbox`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Birr-Rail-Sandbox-Signature': `t=${timestamp},v1=${digest}`,
    },
    body,
  });
};

/** One order, start to finish. Returns how it ended. */
async function placeOrder(n) {
  const reference = `chaos-${n}`;
  let key = `order-${reference}`;
  let payment;
  while (payment === undefined) {
    try {
      payment = await birrRail.payments.create(
        {
          amount_minor: 45_050,
          merchant_reference: reference,
          metadata: { sandbox_behavior: 'never_confirms' },
        },
        { idempotencyKey: key },
      );
      note('201');
    } catch (error) {
      note(error.code ?? 'error');
      if (error.code === 'idempotent_request_interrupted') {
        // The outcome is unknown: look the payment up by our reference before trying again.
        try {
          const page = await birrRail.payments.list({ merchant_reference: reference });
          if (page.data[0] !== undefined) {
            payment = page.data[0];
            break;
          }
          key = `${key}+`; // it never happened: a new attempt, so a new key
        } catch {
          // ask again next time round
        }
      }
      await sleep(2_000);
    }
  }
  const paid = await until(303, () =>
    fetch(`${base}/sandbox/checkout/${payment.id}/pay`, { method: 'POST', redirect: 'manual' }),
  );
  if (paid.status === 404) return 'never reached the provider';
  const eventId = `sbx_evt_chaos_${n}`;
  await until(200, () => sandboxWebhook(payment.id, eventId));
  if (n % 5 === 0) await until(200, () => sandboxWebhook(payment.id, eventId));
  return 'paid';
}

/** Queue depths, every few seconds, while the scenario runs. */
const samples = [];
const sampler = setInterval(() => {
  try {
    samples.push(
      `${at()}  webhooks waiting ${sql("SELECT count(*) FROM provider_webhook_events WHERE status = 'received'")}, ` +
        `events to deliver ${sql("SELECT count(*) FROM outbox_events WHERE status = 'pending'")}, ` +
        `delivered ${deliveries.length}`,
    );
  } catch {
    samples.push(`${at()}  (database unreachable)`);
  }
}, 5_000);

const ready = [];
const prober = setInterval(() => {
  void Promise.all([fetch(`${base}/health`), fetch(`${base}/ready`)])
    .then(([health, readiness]) =>
      ready.push(`${at()} health ${health.status} ready ${readiness.status}`),
    )
    .catch(() => ready.push(`${at()} no answer`));
}, 1_000);

// Traffic, and the failure in the middle of it.
const orders = [];
let n = 0;
const traffic = setInterval(() => orders.push(placeOrder((n += 1))), 1_000 / ORDERS_PER_SECOND);
say(`# chaos: ${scenario}, ${ORDERS_PER_SECOND} orders a second`);
await sleep(30_000);
if (scenario === 'worker-down') {
  worker.kill();
  say(`${at()}  worker killed`);
  await sleep(120_000);
  worker = startProcess('dist/worker.js', log('worker-restarted'), env);
  say(`${at()}  worker restarted`);
  await sleep(30_000);
} else {
  execFileSync('docker', ['stop', '-t', '5', POSTGRES_CONTAINER]);
  say(`${at()}  Postgres stopped`);
  await sleep(20_000);
  execFileSync('docker', ['start', POSTGRES_CONTAINER]);
  while (
    execFileSync(
      'docker',
      ['inspect', '--format', '{{.State.Health.Status}}', POSTGRES_CONTAINER],
      {
        encoding: 'utf8',
      },
    ).trim() !== 'healthy'
  ) {
    await sleep(500);
  }
  say(`${at()}  Postgres back and healthy`);
  await sleep(40_000);
}
clearInterval(traffic);
say(`${at()}  traffic stopped after ${n} orders; waiting for every order to finish`);

const endings = await Promise.allSettled(orders);
const endedAs = new Map();
for (const ending of endings) {
  const what = ending.status === 'fulfilled' ? ending.value : `gave up: ${ending.reason.message}`;
  endedAs.set(what, (endedAs.get(what) ?? 0) + 1);
}
say(`${at()}  orders ended: ${[...endedAs].map(([what, count]) => `${count} ${what}`).join(', ')}`);

// Let the worker and the jobs finish: queues empty, no payment left half-created.
const drained = Date.now();
while (Date.now() - drained < 240_000) {
  const busy = sql(
    `SELECT (SELECT count(*) FROM provider_webhook_events WHERE status = 'received')
          + (SELECT count(*) FROM outbox_events WHERE status = 'pending')
          + (SELECT count(*) FROM payments WHERE status = 'created')`,
  );
  if (busy === '0') break;
  await sleep(1_000);
}
say(
  `${at()}  queues drained ${((Date.now() - drained) / 1000).toFixed(1)} s after the last order finished`,
);
clearInterval(sampler);
clearInterval(prober);

// The checks.
const checks = [];
const check = (name, ok, detail) => {
  checks.push(ok);
  say(`${ok ? 'OK    ' : 'FAILED'}  ${name}: ${detail}`);
};
const one = (statement) => Number(sql(statement));

say('\n## Checked in the database');
const doubled = one(
  `SELECT count(*) FROM (SELECT merchant_reference FROM payments WHERE status <> 'failed'
     GROUP BY merchant_reference HAVING count(*) > 1) d`,
);
check(
  'no order paid twice',
  doubled === 0,
  `${doubled} references with more than one live payment`,
);
const byStatus = sql(
  "SELECT string_agg(status || ' ' || n, ', ') FROM (SELECT status, count(*) AS n FROM payments GROUP BY 1 ORDER BY 1) s",
);
const paidOrders = endedAs.get('paid') ?? 0;
const succeeded = one("SELECT count(*) FROM payments WHERE status = 'succeeded'");
check(
  'every paid order succeeded',
  succeeded === paidOrders,
  `${paidOrders} paid orders; payments: ${byStatus}`,
);
const stuckWebhooks = one(
  "SELECT count(*) FROM provider_webhook_events WHERE status <> 'processed'",
);
check('every provider webhook processed', stuckWebhooks === 0, `${stuckWebhooks} not processed`);
const undelivered = sql(
  "SELECT array_to_string(array_agg(payload->>'id'), ' ') FROM outbox_events",
);
const delivered = new Set(deliveries);
const missing = undelivered.split(' ').filter((id) => id !== '' && !delivered.has(id));
check(
  'every merchant event delivered at least once',
  missing.length === 0,
  `${delivered.size} distinct events received, ${deliveries.length - delivered.size} of them again; ${missing.length} never`,
);
check(
  'every delivery genuinely signed',
  badSignatures === 0,
  `${badSignatures} with a bad signature`,
);
const versions = one(
  `SELECT count(*) FROM payments p
   WHERE p.version <> (SELECT count(*) FROM payment_events e WHERE e.payment_id = p.id)`,
);
check('every payment version matches its history', versions === 0, `${versions} mismatched`);
const unannounced = one(
  `SELECT (SELECT count(*) FROM payment_events) - (SELECT count(*) FROM outbox_events WHERE type LIKE 'payment.%')`,
);
check('every status change announced exactly once', unannounced === 0, `difference ${unannounced}`);
const captures = one(
  "SELECT count(DISTINCT posting_id) FROM ledger_entries WHERE posting_key LIKE 'payment:%:captured'",
);
check('one ledger capture per succeeded payment', captures === succeeded, `${captures} captures`);
const unbalanced = one(
  'SELECT count(*) FROM (SELECT posting_id FROM ledger_entries GROUP BY 1 HAVING sum(amount_minor) <> 0) u',
);
check('every ledger posting balances', unbalanced === 0, `${unbalanced} unbalanced`);

say('\n## What the clients saw, by second (answer x count)');
for (const [second, counts] of [...outcomes].sort((a, b) => a[0] - b[0])) {
  const line = [...counts].map(([what, count]) => `${what} x${count}`).join(', ');
  if (!/^((201|200|303) x\d+(, )?)+$/.test(line)) say(`${String(second).padStart(4)} s  ${line}`);
}
say('(seconds with only successful answers left out)');
say('\n## Health and readiness, where they changed');
let last = '';
for (const line of ready) {
  const state = line.slice(7);
  if (state !== last) say(line);
  last = state;
}
say('\n## Queues, every 5 seconds');
for (const line of samples) say(line);

api.kill();
worker.kill();
receiver.close();
writeFileSync(join(RESULTS, `${scenario}.txt`), `${report.join('\n')}\n`);
process.exit(checks.every(Boolean) ? 0 : 1);
