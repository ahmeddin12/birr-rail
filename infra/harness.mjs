// Shared by the load tests (infra/load) and the chaos tests (infra/chaos): a fresh database, the
// built API and worker started against it, and SQL run straight in the Postgres container.
// Build first (pnpm build); Postgres must be up (pnpm infra:up).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');
export const API_DIR = join(ROOT, 'apps/api');
export const POSTGRES_CONTAINER = 'birr-rail-postgres-1';

/** One SQL statement, run with psql in the container; returns its first column as text. */
export function sql(statement, database) {
  return execFileSync(
    'docker',
    ['exec', POSTGRES_CONTAINER, 'psql', '-U', 'birrrail', '-d', database, '-tAc', statement],
    // Errors reach the caller as exceptions; printed too, they would clutter a chaos run.
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

/** CPU seconds a process has used so far. */
export function cpuSeconds(pid) {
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

/** Everything the API, the worker and the CLIs read, for a run on its own database and port. */
export function appEnv({ database, port, nodeEnv, overrides = {} }) {
  return {
    ...process.env,
    NODE_ENV: nodeEnv,
    BIRRRAIL_PORT: String(port),
    BIRRRAIL_DATABASE_URL: `postgresql://birrrail:birrrail@127.0.0.1:5440/${database}`,
    BIRRRAIL_LOG_LEVEL: 'info',
    BIRRRAIL_SANDBOX_WEBHOOK_SECRET: 'harness-only-sandbox-webhook-secret-0123456789',
    BIRRRAIL_WEBHOOK_SIGNING_KEY: 'harness-only-webhook-signing-key-0123456789abcdef',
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
    ...overrides,
  };
}

/** Drops and recreates the database, then applies every migration. */
export function freshDatabase(database, env) {
  sql(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, 'payments');
  sql(`CREATE DATABASE ${database}`, 'payments');
  // On Windows pnpm is a .cmd script, which Node starts only through a shell: one fixed string.
  const migrate =
    process.platform === 'win32'
      ? spawnSync('pnpm exec prisma migrate deploy', {
          cwd: API_DIR,
          env,
          shell: true,
          encoding: 'utf8',
        })
      : spawnSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
          cwd: API_DIR,
          env,
          encoding: 'utf8',
        });
  if (migrate.status !== 0)
    throw new Error(`Migrations failed:\n${migrate.stdout}${migrate.stderr}`);
}

/** A merchant and its API key, through the CLI people use. */
export function createMerchant(env, name) {
  const created = execFileSync(process.execPath, ['dist/cli/create-merchant.js', name], {
    cwd: API_DIR,
    env,
    encoding: 'utf8',
  });
  const key = /API key:\s+(brk_test_\S+)/.exec(created)?.[1];
  if (key === undefined) throw new Error(`Could not create the merchant ${name}`);
  return key;
}

/**
 * Starts a built entry point (dist/main.js, dist/worker.js). Its logs go straight to a file the
 * child holds itself: piped through this process, they would stall the child whenever this
 * process is busy and the pipe filled up.
 */
export function startProcess(script, logPath, env, nodeArgs = []) {
  const log = openSync(logPath, 'w');
  return spawn(process.execPath, [...nodeArgs, script], {
    cwd: API_DIR,
    env,
    stdio: ['ignore', log, log],
  });
}

export async function waitForHealth(port, seconds = 30) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`Nothing healthy on port ${port}`);
    await new Promise((done) => setTimeout(done, 500));
  }
}
