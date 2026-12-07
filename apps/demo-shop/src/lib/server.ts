import 'server-only';
import { Client } from '@birr-rail/sdk';
import pg from 'pg';
import { OrderStore, SCHEMA } from './orders';

// Everything that holds a secret or a connection: server code only, read on first use so a
// build never needs the settings.

function setting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set. See apps/demo-shop/.env.example.`);
  }
  return value;
}

/** Where customers reach the shop, without a trailing slash. */
export function shopUrl(): string {
  return (process.env.DEMO_SHOP_URL ?? 'http://localhost:3200').replace(/\/+$/, '');
}

export function webhookSecret(): string {
  return setting('BIRRRAIL_WEBHOOK_SECRET');
}

let client: Client | undefined;

export function birrRail(): Client {
  client ??= new Client({
    apiKey: setting('BIRRRAIL_API_KEY'),
    baseUrl: setting('BIRRRAIL_API_URL'),
  });
  return client;
}

let pool: pg.Pool | undefined;
let store: Promise<OrderStore> | undefined;

/** The order store, its tables created on first use. */
export function orderStore(): Promise<OrderStore> {
  const current = (pool ??= new pg.Pool({
    connectionString: setting('DEMO_SHOP_DATABASE_URL'),
    max: 5,
  }));
  store ??= current.query(SCHEMA).then(
    () => new OrderStore(current),
    (error: unknown) => {
      store = undefined; // try again on the next request
      throw error;
    },
  );
  return store;
}
