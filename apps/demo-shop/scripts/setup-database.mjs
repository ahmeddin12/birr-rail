// Creates the shop's database if it does not exist yet. The shop creates its tables itself, on
// first use. Usage: pnpm --filter @birr-rail/demo-shop db:setup (reads .env.local).
import { existsSync } from 'node:fs';
import pg from 'pg';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');

const configured = process.env.DEMO_SHOP_DATABASE_URL;
if (configured === undefined || configured === '') {
  console.error('Set DEMO_SHOP_DATABASE_URL in apps/demo-shop/.env.local (see .env.example).');
  process.exit(1);
}
const url = new URL(configured);
const name = decodeURIComponent(url.pathname.slice(1));
if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
  console.error('DEMO_SHOP_DATABASE_URL must name a database of lowercase letters, digits and _.');
  process.exit(1);
}

// CREATE DATABASE runs from another database on the same server.
url.pathname = '/postgres';
const server = new pg.Client({ connectionString: url.href });
await server.connect();
try {
  const { rowCount } = await server.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (rowCount === 0) {
    await server.query(`CREATE DATABASE ${name}`);
    console.log(`Created the database ${name}.`);
  } else {
    console.log(`The database ${name} already exists.`);
  }
} finally {
  await server.end();
}
