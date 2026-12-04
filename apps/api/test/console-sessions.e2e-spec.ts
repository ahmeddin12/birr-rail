import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleSessionResponse } from '../src/auth/console-sessions.controller.js';
import { hashSessionToken } from '../src/auth/console-session.js';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { MerchantResponse } from '../src/merchants/merchant.response.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const HOUR_MS = 3_600_000;

describe('Console sessions', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;
  let merchant: TestMerchant;
  let other: TestMerchant;

  const api = () => request(app.getHttpServer());
  const errorCode = (response: { body: unknown }) => (response.body as ApiErrorBody).error.code;

  const signIn = async (key: string) =>
    (await api().post('/v1/console/sessions').set('Authorization', `Bearer ${key}`).expect(201))
      .body as ConsoleSessionResponse;

  const asMerchant = (token: string) =>
    api().get('/v1/merchant').set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Console Merchant');
    other = await createMerchantWithKey(app, 'Console Other Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('signing in', () => {
    it('exchanges an API key for a session token that expires in 8 hours', async () => {
      const before = Date.now();
      const session = await signIn(merchant.key);

      expect(session).toMatchObject({
        object: 'console_session',
        merchant: { id: merchant.id, name: 'Console Merchant', object: 'merchant' },
      });
      expect(session.token).toMatch(/^brs_[A-Za-z0-9_-]{43}$/);
      const expiresIn = new Date(session.expires_at).getTime() - before;
      expect(expiresIn).toBeGreaterThan(8 * HOUR_MS - 60_000);
      expect(expiresIn).toBeLessThan(8 * HOUR_MS + 60_000);
    });

    it('stores only the hash of the token, never the token', async () => {
      const session = await signIn(merchant.key);
      const row = await prisma.consoleSession.findUniqueOrThrow({
        where: { tokenHash: hashSessionToken(session.token) },
      });

      expect(row.apiKeyId).toBe(merchant.keyId);
      expect(JSON.stringify(row)).not.toContain(session.token);
    });

    it('refuses a revoked key', async () => {
      const spare = await createMerchantWithKey(app, 'Console Revoked Merchant');
      await prisma.apiKey.update({ where: { id: spare.keyId }, data: { revokedAt: new Date() } });

      const response = await api()
        .post('/v1/console/sessions')
        .set('Authorization', `Bearer ${spare.key}`)
        .expect(401);
      expect(errorCode(response)).toBe('invalid_api_key');
    });

    it('refuses a session: one that could open sessions could keep itself alive forever', async () => {
      const session = await signIn(merchant.key);

      const response = await api()
        .post('/v1/console/sessions')
        .set('Authorization', `Bearer ${session.token}`)
        .expect(403);
      expect(response.body).toMatchObject({
        error: { type: 'permission_error', code: 'api_key_required' },
      });
    });
  });

  describe('using a session', () => {
    it("acts as its merchant, and sees no other merchant's resources", async () => {
      const session = await signIn(merchant.key);
      const created = await api()
        .post('/v1/payments')
        .set('Authorization', `Bearer ${other.key}`)
        .set('Idempotency-Key', randomUUID())
        .send({ amount_minor: 1_000 })
        .expect(201);

      const me = await asMerchant(session.token).expect(200);
      expect((me.body as MerchantResponse).id).toBe(merchant.id);
      const theirs = await api()
        .get(`/v1/payments/${(created.body as PaymentResponse).id}`)
        .set('Authorization', `Bearer ${session.token}`)
        .expect(404);
      expect(errorCode(theirs)).toBe('payment_not_found');
    });

    it('stops working once it has expired', async () => {
      const session = await signIn(merchant.key);
      await prisma.$executeRaw`
        UPDATE console_sessions
        SET created_at = now() - interval '9 hours', expires_at = now() - interval '1 hour'
        WHERE token_hash = ${hashSessionToken(session.token)}`;

      const response = await asMerchant(session.token).expect(401);
      expect(errorCode(response)).toBe('invalid_session');
      expect(response.headers['www-authenticate']).toBe('Bearer');
    });

    it('rejects a well-formed token that was never issued', async () => {
      const response = await asMerchant(`brs_${'A'.repeat(43)}`).expect(401);
      expect(errorCode(response)).toBe('invalid_session');
    });

    it('ends when the key that opened it is revoked; sessions of other keys go on', async () => {
      const owner = await createMerchantWithKey(app, 'Console Two Keys Merchant');
      const second = (
        await api().post('/v1/api-keys').set('Authorization', `Bearer ${owner.key}`).expect(201)
      ).body as { id: string; key: string };
      const fromFirst = await signIn(owner.key);
      const fromSecond = await signIn(second.key);

      await api()
        .post(`/v1/api-keys/${owner.keyId}/revoke`)
        .set('Authorization', `Bearer ${fromSecond.token}`)
        .expect(200);

      expect(errorCode(await asMerchant(fromFirst.token).expect(401))).toBe('invalid_session');
      await asMerchant(fromSecond.token).expect(200);
    });
  });

  describe('signing out', () => {
    it('ends the session at once', async () => {
      const session = await signIn(merchant.key);

      await api()
        .delete('/v1/console/sessions/current')
        .set('Authorization', `Bearer ${session.token}`)
        .expect(204);

      expect(errorCode(await asMerchant(session.token).expect(401))).toBe('invalid_session');
      expect(
        await prisma.consoleSession.count({
          where: { tokenHash: hashSessionToken(session.token) },
        }),
      ).toBe(0);
    });

    it('ends only that session', async () => {
      const leaving = await signIn(merchant.key);
      const staying = await signIn(merchant.key);

      await api()
        .delete('/v1/console/sessions/current')
        .set('Authorization', `Bearer ${leaving.token}`)
        .expect(204);

      await asMerchant(staying.token).expect(200);
    });

    it('is not something an API key can do: keys are revoked instead', async () => {
      const response = await api()
        .delete('/v1/console/sessions/current')
        .set('Authorization', `Bearer ${merchant.key}`)
        .expect(403);
      expect(errorCode(response)).toBe('console_session_required');
      await asMerchant(merchant.key).expect(200);
    });
  });

  it('GET /v1/merchant describes the merchant behind an API key too', async () => {
    const response = await asMerchant(merchant.key).expect(200);
    expect(response.body).toMatchObject({
      id: merchant.id,
      object: 'merchant',
      name: 'Console Merchant',
    });
  });
});
