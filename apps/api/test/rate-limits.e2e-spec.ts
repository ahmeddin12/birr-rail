import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { bootApp } from './support/app.js';
import { createMerchantWithKey } from './support/fixtures.js';

const GENEROUS = '1000000';

describe('Rate limits', () => {
  let app: INestApplication<Server> | undefined;

  /** An app whose limits are the generous test defaults, except those given. */
  const boot = async (limits: Record<string, string>) => {
    app = await bootApp({
      envOverrides: {
        BIRRRAIL_RATE_LIMIT_PER_IP: GENEROUS,
        BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP: GENEROUS,
        BIRRRAIL_RATE_LIMIT_PER_MERCHANT: GENEROUS,
        ...limits,
      },
    });
    return app;
  };

  /** Sends n identical requests one after another, and returns their statuses. */
  const statuses = async (n: number, send: () => request.Test) => {
    const seen: number[] = [];
    for (let i = 0; i < n; i += 1) seen.push((await send()).status);
    return seen;
  };

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('limits each merchant, wherever its requests come from, and no other merchant', async () => {
    const server = (await boot({ BIRRRAIL_RATE_LIMIT_PER_MERCHANT: '5' })).getHttpServer();
    const busy = await createMerchantWithKey(app as INestApplication, 'Busy Merchant');
    const quiet = await createMerchantWithKey(app as INestApplication, 'Quiet Merchant');
    const list = (key: string) =>
      request(server).get('/v1/payments').set('Authorization', `Bearer ${key}`);

    expect(await statuses(5, () => list(busy.key))).toEqual([200, 200, 200, 200, 200]);
    const refused = await list(busy.key);

    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toMatch(/^[1-9]\d*$/);
    expect(refused.body).toMatchObject({
      error: {
        type: 'rate_limit_error',
        code: 'rate_limited',
        details: { retry_after_seconds: Number(refused.headers['retry-after']) },
        request_id: refused.headers['request-id'] as string,
      },
    });
    expect((await list(quiet.key)).status).toBe(200);
  });

  it('limits each address on everything, except health checks', async () => {
    const server = (await boot({ BIRRRAIL_RATE_LIMIT_PER_IP: '5' })).getHttpServer();

    expect(await statuses(5, () => request(server).get('/v1/payments'))).toEqual([
      401, 401, 401, 401, 401,
    ]);
    expect((await request(server).get('/v1/payments')).status).toBe(429);
    expect((await request(server).get('/sandbox/checkout/anything')).status).toBe(429);
    expect(await statuses(10, () => request(server).get('/health'))).toEqual(
      Array.from({ length: 10 }, () => 200),
    );
  });

  it('allows few Console sign-in attempts from one address, without limiting the rest', async () => {
    const server = (await boot({ BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP: '2' })).getHttpServer();
    const signIn = () =>
      request(server)
        .post('/v1/console/sessions')
        .set('Authorization', `Bearer brk_test_${'x'.repeat(43)}`);

    expect(await statuses(2, signIn)).toEqual([401, 401]);
    expect((await signIn()).status).toBe(429);
    expect((await request(server).get('/v1/payments')).status).toBe(401);
  });

  describe('behind a proxy', () => {
    const from = (server: Server, address: string) =>
      request(server).get('/v1/payments').set('X-Forwarded-For', address);

    it('tells clients apart by X-Forwarded-For when told to trust one proxy', async () => {
      const server = (
        await boot({ BIRRRAIL_RATE_LIMIT_PER_IP: '2', BIRRRAIL_TRUST_PROXY_HOPS: '1' })
      ).getHttpServer();

      expect(await statuses(3, () => from(server, '203.0.113.1'))).toEqual([401, 401, 429]);
      expect((await from(server, '203.0.113.2')).status).toBe(401);
    });

    it('ignores X-Forwarded-For otherwise, so a client cannot dodge its limit with it', async () => {
      const server = (await boot({ BIRRRAIL_RATE_LIMIT_PER_IP: '2' })).getHttpServer();

      expect((await from(server, '203.0.113.1')).status).toBe(401);
      expect((await from(server, '203.0.113.2')).status).toBe(401);
      expect((await from(server, '203.0.113.3')).status).toBe(429);
    });
  });
});
