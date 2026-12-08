// Runs one load scenario against a fresh Birr Rail, then checks from the database that nothing
// went wrong under load. Build first (pnpm build); Postgres must be up (pnpm infra:up).
//
//   node infra/load/run.mjs payments [--rate 50] [--duration 5m] [--label name]
//   node infra/load/run.mjs webhooks [--label name]
//
// Writes infra/load/results/<label>.json (k6's summary) and <label>.txt (what this prints);
// the API's and the worker's logs go to <label>-api.log and <label>-worker.log.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dirname, '../..');
const API_DIR = join(ROOT, 'apps/api');
const RESULTS = join(ROOT, 'infra/load/results');
const POSTGRES_CONTAINER = 'birr-rail-postgres-1';
const DATABASE = 'payments_load';
const PORT = 3950;
const SANDBOX_SECRET = 'load-only-sandbox-webhook-secret-0123456789';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    rate: { type: 'string', default: '50' },
    duration: { type: 'string', default: '5m' },
    label: { type: 'string' },
    // Record a CPU profile of the API while the load runs: <label>-api.cpuprofile.
    profile: { type: 'boolean', default: false },
    // Diagnosis only: commits stop waiting for the disk, to see how much of the latency that is.
    // Never for real data: a crash could lose payments that were already confirmed.
    'diagnose-commit-wait': { type: 'boolean', default: false },
  },
});
const scenario = positionals[0];
if (scenario !== 'payments' && scenario !== 'webhooks') {
  console.error('Usage: node infra/load/run.mjs payments|webhooks [--rate 50] [--duration 5m]');
  process.exit(1);
}
const label =
  values.label ?? `${scenario}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`;
mkdirSync(RESULTS, { recursive: true });
const report = [];
const say = (line) => {
  console.log(line);
  report.push(line);
};

/** CPU seconds a process has used so far. */
function cpuSeconds(pid) {
  const output =
    process.platform === 'win32'
      ? execFileSync(
          'powershell',
          ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`],
          { encoding: 'utf8' },
        )
      : execFileSync('ps', ['-o', 'times=', '-p', String(pid)], { encoding: 'utf8' });
  return Number(output.trim().replace(',', '.'));
}

/** One SQL statement in the load-test database; returns its first column as text. */
const sql = (statement, database = DATABASE) =>
  execFileSync(
    'docker',
    ['exec', POSTGRES_CONTAINER, 'psql', '-U', 'birrrail', '-d', database, '-tAc', statement],
    {
      encoding: 'utf8',
    },
  ).trim();

const env = {
  ...process.env,
  NODE_ENV: 'production',
  BIRRRAIL_PORT: String(PORT),
  BIRRRAIL_DATABASE_URL: `postgresql://birrrail:birrrail@127.0.0.1:5440/${DATABASE}`,
  BIRRRAIL_LOG_LEVEL: 'info',
  BIRRRAIL_SANDBOX_WEBHOOK_SECRET: SANDBOX_SECRET,
  BIRRRAIL_WEBHOOK_SIGNING_KEY: 'load-only-webhook-signing-key-0123456789abcdef',
  BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'false',
  BIRRRAIL_SANDBOX_CHECKOUT_URL: '',
  BIRRRAIL_SANDBOX_WEBHOOK_URL: '',
  BIRRRAIL_CHAPA_SECRET_KEY: '',
  BIRRRAIL_CHAPA_WEBHOOK_SECRET: '',
  // One client sends everything: the limits would measure themselves, not the system.
  BIRRRAIL_RATE_LIMIT_PER_IP: '1000000',
  BIRRRAIL_RATE_LIMIT_PER_MERCHANT: '1000000',
  BIRRRAIL_METRICS_TOKEN: '',
  BIRRRAIL_SENTRY_DSN: '',
};

say(
  `# ${label}: ${scenario}${scenario === 'payments' ? ` at ${values.rate}/s for ${values.duration}` : ''}`,
);
say(
  `Machine: ${cpus()[0]?.model.trim()}, ${cpus().length} threads, ${Math.round(totalmem() / 2 ** 30)} GB; Node ${process.version}`,
);

// A fresh database every run, so runs compare.
sql(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`, 'payments');
sql(`CREATE DATABASE ${DATABASE}`, 'payments');
if (values['diagnose-commit-wait']) {
  sql(`ALTER DATABASE ${DATABASE} SET synchronous_commit = off`, 'payments');
  say('DIAGNOSIS ONLY: synchronous_commit is off for this run');
}
const migrate = spawnSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
  cwd: API_DIR,
  env,
  shell: process.platform === 'win32',
  encoding: 'utf8',
});
if (migrate.status !== 0) throw new Error(`Migrations failed:\n${migrate.stdout}${migrate.stderr}`);
const created = execFileSync(process.execPath, ['dist/cli/create-merchant.js', 'Load Test'], {
  cwd: API_DIR,
  env,
  encoding: 'utf8',
});
const apiKey = /API key:\s+(brk_test_\S+)/.exec(created)?.[1];
if (apiKey === undefined) throw new Error('Could not create the load-test merchant');

// Logs go straight to a file the child holds itself. Piped through this process, they would
// stall the API whenever this process is busy (it waits on k6 below) and the pipe filled up.
const start = (script, name, nodeArgs = [], extraEnv = {}) => {
  const log = openSync(join(RESULTS, `${label}-${name}.log`), 'w');
  return spawn(process.execPath, [...nodeArgs, script], {
    cwd: API_DIR,
    env: { ...env, ...extraEnv },
    stdio: ['ignore', log, log],
  });
};
// The worker first: its start-up work should not land on the measured requests.
const worker = start('dist/worker.js', 'worker');
const api = values.profile
  ? start(
      'dist/main.js',
      'api',
      ['--import', pathToFileURL(join(ROOT, 'infra/load/cpu-profile.mjs')).href],
      {
        // From the end of the warm-up, for a minute of the measured load.
        BIRRRAIL_LOAD_PROFILE_DELAY_SECONDS: '40',
        BIRRRAIL_LOAD_PROFILE_SECONDS: '60',
        BIRRRAIL_LOAD_PROFILE_FILE: join(RESULTS, `${label}-api.cpuprofile`),
      },
    )
  : start('dist/main.js', 'api');

try {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break;
    } catch {
      // not listening yet
    }
    if (attempt > 60) throw new Error('The API did not start');
    await new Promise((done) => setTimeout(done, 500));
  }

  // Measures that disk stalls and a busy laptop do not move: CPU the API spent per request, and
  // write-ahead log written per payment (pg_stat_wal counts for the whole server).
  const walBytes = () => Number(sql('SELECT wal_bytes FROM pg_stat_wal', 'payments'));
  const walBefore = walBytes();
  const apiCpuBefore = cpuSeconds(api.pid);

  const script = scenario === 'payments' ? 'create-payments.js' : 'webhook-burst.js';
  const k6 = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${join(ROOT, 'infra/load/k6')}:/scripts:ro`,
      '-v',
      `${RESULTS}:/results`,
      '-e',
      `BASE_URL=http://host.docker.internal:${PORT}`,
      '-e',
      `API_KEY=${apiKey}`,
      '-e',
      `SANDBOX_SECRET=${SANDBOX_SECRET}`,
      '-e',
      `RATE=${values.rate}`,
      '-e',
      `DURATION=${values.duration}`,
      'grafana/k6:1.8.3',
      'run',
      '--quiet',
      '--summary-export',
      `/results/${label}.json`,
      `/scripts/${script}`,
    ],
    { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' }, maxBuffer: 64 * 2 ** 20 },
  );
  say(k6.stdout.trim());
  if (k6.stderr.trim() !== '') say(k6.stderr.trim());
  const k6Ended = Date.now();

  say('\n## Checked in the database');
  if (scenario === 'payments') {
    const summary = JSON.parse(readFileSync(join(RESULTS, `${label}.json`), 'utf8'));
    const firstCreates = summary.metrics.first_creates?.count ?? 0;
    // Requests the clients gave up on may still be finishing: wait until every key has its answer.
    const settled = Date.now();
    while (
      sql("SELECT count(*) FROM idempotency_keys WHERE status = 'in_progress'") !== '0' &&
      Date.now() - settled < 120_000
    ) {
      await new Promise((done) => setTimeout(done, 500));
    }
    const payments = Number(sql('SELECT count(*) FROM payments'));
    const requests = summary.metrics.http_reqs?.count ?? 0;
    const updates = Number(sql('SELECT sum(n_tup_upd) FROM pg_stat_user_tables'));
    say(
      `Per request: ${(((cpuSeconds(api.pid) - apiCpuBefore) * 1000) / requests).toFixed(1)} ms of API CPU. ` +
        `Per payment: ${((walBytes() - walBefore) / payments / 1024).toFixed(1)} kB of write-ahead log, ` +
        `${(updates / payments).toFixed(2)} row updates`,
    );
    // Every payment must come from exactly one Idempotency-Key, counted on the server: a client
    // that lost an answer never learns of the payment it made. A key names its payment in a 201,
    // or in a 502's details when the provider did not answer (the payment exists, its outcome
    // unknown until a job asks the provider).
    const [keys, named] = sql(
      `SELECT count(*) || ' ' || count(DISTINCT payment_id) FROM (
         SELECT coalesce(response_body->>'id', response_body->'error'->'details'->>'payment_id') AS payment_id
         FROM idempotency_keys WHERE status = 'completed'
       ) answered WHERE payment_id IS NOT NULL`,
    )
      .split(' ')
      .map(Number);
    say(
      `Payments: ${payments}; keys whose answer names a payment: ${keys}, naming ${named} distinct payments; creates the clients saw: ${firstCreates}`,
    );
    say(
      `Answers by status: ${sql("SELECT string_agg(coalesce(response_status::text, status::text) || ' x' || n, ', ') FROM (SELECT response_status, status, count(*) AS n FROM idempotency_keys GROUP BY 1, 2 ORDER BY 1) s")}`,
    );
    say(
      payments === named && named === keys
        ? 'OK: every payment came from exactly one key; no retry made a second one'
        : 'FAILED: payments and keys do not match one to one (the database is kept for a look)',
    );
  } else {
    // The worker drains the queue after the burst: how long does that take?
    let waiting = Number.POSITIVE_INFINITY;
    while (waiting > 0 && Date.now() - k6Ended < 300_000) {
      waiting = Number(
        sql("SELECT count(*) FROM provider_webhook_events WHERE status = 'received'"),
      );
      if (waiting > 0) await new Promise((done) => setTimeout(done, 250));
    }
    say(
      `Worker drained the queue ${((Date.now() - k6Ended) / 1000).toFixed(1)} s after the burst ended`,
    );
    const stored = sql('SELECT count(*) FROM provider_webhook_events');
    const processed = sql(
      "SELECT count(*) FROM provider_webhook_events WHERE status = 'processed'",
    );
    const succeeded = sql("SELECT count(*) FROM payments WHERE status = 'succeeded'");
    const announced = sql("SELECT count(*) FROM outbox_events WHERE type = 'payment.succeeded'");
    const postings = sql(
      "SELECT count(DISTINCT posting_id) FROM ledger_entries WHERE posting_key LIKE 'payment:%:captured'",
    );
    say(
      `Stored events: ${stored} of 1000 deliveries (duplicates are stored once); processed: ${processed}`,
    );
    say(
      `Payments succeeded: ${succeeded} of 200; payment.succeeded announced: ${announced}; ledger captures: ${postings}`,
    );
    const ok =
      stored === '800' &&
      processed === '800' &&
      succeeded === '200' &&
      announced === '200' &&
      postings === '200';
    say(
      ok ? 'OK: every payment moved once, announced once, posted once' : 'FAILED: see the counts',
    );
  }
} finally {
  api.kill();
  worker.kill();
  writeFileSync(join(RESULTS, `${label}.txt`), `${report.join('\n')}\n`);
  // The database stays until the next run, to be looked at; that run starts afresh.
}
