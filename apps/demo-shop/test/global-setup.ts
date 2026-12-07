import pg from 'pg';
import { SCHEMA } from '../src/lib/orders';
import { SHOP_TEST_DATABASE, shopTestDatabaseUrl } from './test-database';

/** Creates the shop's test database on first use, and its tables. */
export default async function setup(): Promise<void> {
  const server = new pg.Client({ connectionString: shopTestDatabaseUrl('postgres') });
  await server.connect();
  try {
    const { rowCount } = await server.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      SHOP_TEST_DATABASE,
    ]);
    if (rowCount === 0) await server.query(`CREATE DATABASE ${SHOP_TEST_DATABASE}`);
  } finally {
    await server.end();
  }

  const database = new pg.Client({ connectionString: shopTestDatabaseUrl() });
  await database.connect();
  try {
    await database.query(SCHEMA);
  } finally {
    await database.end();
  }
}
