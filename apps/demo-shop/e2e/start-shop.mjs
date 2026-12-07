// Prepares the smoke test's world, then starts the built shop. Run by playwright.config.ts after
// the API is up (so Birr Rail's test database is migrated) and before the worker starts.
import { execFileSync, spawn } from 'node:child_process';
import pg from 'pg';

const apiDir = process.env.SMOKE_API_DIR;
const apiEnv = JSON.parse(process.env.SMOKE_API_ENV ?? '{}');
const shopUrl = process.env.DEMO_SHOP_URL;
const shopDatabase = new URL(process.env.DEMO_SHOP_DATABASE_URL ?? '');
for (const url of [new URL(apiEnv.BIRRRAIL_DATABASE_URL), shopDatabase]) {
  if (!url.pathname.endsWith('_test'))
    throw new Error(`Refusing a non-test database: ${url.pathname}`);
}

async function withClient(connectionString, work) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Events the API's e2e tests left pending belong to merchants that will never answer. Finish
// them, so the worker gets to this test's events at once instead of after them.
await withClient(apiEnv.BIRRRAIL_DATABASE_URL, (client) =>
  client.query(
    `UPDATE outbox_events SET status = 'no_endpoint', finished_at = now() WHERE status = 'pending'`,
  ),
);

// The shop's own database; the shop creates its tables on first use.
const shopDatabaseName = shopDatabase.pathname.slice(1);
await withClient(
  Object.assign(new URL(shopDatabase), { pathname: '/postgres' }).href,
  async (client) => {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      shopDatabaseName,
    ]);
    if (rowCount === 0) await client.query(`CREATE DATABASE ${shopDatabaseName}`);
  },
);

// A merchant for the shop, with its webhook URL set: the shop's key and signing secret.
const seeded = JSON.parse(
  execFileSync(
    process.execPath,
    ['dist/cli/seed-demo-shop.js', `${shopUrl}/api/webhooks/birr-rail`, '--json'],
    { cwd: apiDir, env: { ...process.env, ...apiEnv }, encoding: 'utf8' },
  )
    .trim()
    .split('\n')
    .at(-1),
);

const shop = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'start', '--port', process.env.SMOKE_SHOP_PORT ?? '3931'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      BIRRRAIL_API_KEY: seeded.api_key,
      BIRRRAIL_WEBHOOK_SECRET: seeded.webhook_secret,
    },
  },
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shop.kill(signal));
shop.on('exit', (code) => process.exit(code ?? 0));
