import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiKeyResponse } from '../src/auth/api-keys.controller.js';
import { ApiKeysService, MAX_ACTIVE_API_KEYS } from '../src/auth/api-keys.service.js';
import type { ConsoleSessionResponse } from '../src/auth/console-sessions.controller.js';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { Page } from '../src/pagination/cursor.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const rounds = Array.from({ length: 20 }, (_, index) => index + 1);

describe('API keys', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  let merchant: TestMerchant;
  let other: TestMerchant;

  const errorCode = (response: { body: unknown }) => (response.body as ApiErrorBody).error.code;
  const as = (credential: string) => ({
    list: (query = '') =>
      request(baseUrl).get(`/v1/api-keys${query}`).set('Authorization', `Bearer ${credential}`),
    create: () =>
      request(baseUrl).post('/v1/api-keys').set('Authorization', `Bearer ${credential}`),
    revoke: (id: string) =>
      request(baseUrl)
        .post(`/v1/api-keys/${id}/revoke`)
        .set('Authorization', `Bearer ${credential}`),
  });
  const keysOf = async (credential: string, query = '?limit=100') =>
    ((await as(credential).list(query).expect(200)).body as Page<ApiKeyResponse>).data;
  const activeCount = (merchantId: string) =>
    prisma.apiKey.count({ where: { merchantId, revokedAt: null } });

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
    merchant = await createMerchantWithKey(app, 'Keys Merchant');
    other = await createMerchantWithKey(app, 'Keys Other Merchant');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('creating', () => {
    it('shows the new key once; it works at once and is never listed again', async () => {
      const created = (await as(merchant.key).create().expect(201)).body as ApiKeyResponse;

      expect(created).toMatchObject({ object: 'api_key', current: false, revoked_at: null });
      expect(created.key).toMatch(/^brk_test_[A-Za-z0-9_-]{43}$/);
      expect(created.key?.startsWith(created.prefix)).toBe(true);
      await request(baseUrl)
        .get('/v1/merchant')
        .set('Authorization', `Bearer ${created.key ?? ''}`)
        .expect(200);
      const listed = (await keysOf(merchant.key)).find((key) => key.id === created.id);
      expect(listed).toBeDefined();
      expect(listed).not.toHaveProperty('key');
    });

    it(`refuses more than ${MAX_ACTIVE_API_KEYS} active keys; revoking one frees a slot`, async () => {
      const owner = await createMerchantWithKey(app, 'Keys Full Merchant');
      for (let index = 1; index < MAX_ACTIVE_API_KEYS; index += 1) {
        await as(owner.key).create().expect(201);
      }

      const refused = await as(owner.key).create().expect(409);
      expect(errorCode(refused)).toBe('too_many_api_keys');
      expect(await activeCount(owner.id)).toBe(MAX_ACTIVE_API_KEYS);

      const [newest] = await keysOf(owner.key);
      await as(owner.key)
        .revoke(newest?.id ?? '')
        .expect(200);
      await as(owner.key).create().expect(201);
    });
  });

  describe('listing', () => {
    it("lists the merchant's own keys, newest first, marking the one in use", async () => {
      const owner = await createMerchantWithKey(app, 'Keys List Merchant');
      const second = (await as(owner.key).create().expect(201)).body as ApiKeyResponse;

      const keys = await keysOf(owner.key);

      expect(keys.map((key) => key.id)).toEqual([second.id, owner.keyId]);
      expect(keys.map((key) => key.current)).toEqual([false, true]);
      expect(keys.map((key) => key.id)).not.toContain(other.keyId);
    });

    it('through a Console session, marks the key the session was opened with', async () => {
      const session = (
        await request(baseUrl)
          .post('/v1/console/sessions')
          .set('Authorization', `Bearer ${merchant.key}`)
          .expect(201)
      ).body as ConsoleSessionResponse;

      const current = (await keysOf(session.token)).filter((key) => key.current);

      expect(current.map((key) => key.id)).toEqual([merchant.keyId]);
    });

    it('pages through keys with a cursor, each exactly once', async () => {
      const owner = await createMerchantWithKey(app, 'Keys Paging Merchant');
      for (let index = 0; index < 4; index += 1) {
        await as(owner.key).create().expect(201);
      }
      // Five keys sharing one timestamp: the id alone must keep the pages apart.
      await prisma.apiKey.updateMany({
        where: { merchantId: owner.id },
        data: { createdAt: new Date('2026-12-01T00:00:00.000Z') },
      });

      const seen: string[] = [];
      let query = '?limit=2';
      for (;;) {
        const page = (await as(owner.key).list(query).expect(200)).body as Page<ApiKeyResponse>;
        seen.push(...page.data.map((key) => key.id));
        if (page.next_cursor === null) break;
        query = `?limit=2&cursor=${page.next_cursor}`;
      }

      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
      expect(seen).toEqual([...seen].sort().reverse());
    });
  });

  describe('revoking', () => {
    it('revokes a key: it stops working at once, and revoking again changes nothing', async () => {
      const victim = (await as(merchant.key).create().expect(201)).body as ApiKeyResponse;

      const revoked = (await as(merchant.key).revoke(victim.id).expect(200)).body as ApiKeyResponse;
      expect(revoked.revoked_at).not.toBeNull();
      const response = await request(baseUrl)
        .get('/v1/merchant')
        .set('Authorization', `Bearer ${victim.key ?? ''}`)
        .expect(401);
      expect(errorCode(response)).toBe('invalid_api_key');

      const again = (await as(merchant.key).revoke(victim.id).expect(200)).body as ApiKeyResponse;
      expect(again.revoked_at).toBe(revoked.revoked_at);
    });

    it("answers 404 for another merchant's key, an unknown id or a malformed one", async () => {
      expect(errorCode(await as(merchant.key).revoke(other.keyId).expect(404))).toBe(
        'api_key_not_found',
      );
      await as(merchant.key).revoke(randomUUID()).expect(404);
      await as(merchant.key).revoke('not-a-uuid').expect(404);
      await request(baseUrl)
        .get('/v1/merchant')
        .set('Authorization', `Bearer ${other.key}`)
        .expect(200);
    });

    it('refuses to revoke the last active key, which would lock the merchant out', async () => {
      const owner = await createMerchantWithKey(app, 'Keys Last Merchant');

      const response = await as(owner.key).revoke(owner.keyId).expect(409);

      expect(errorCode(response)).toBe('last_active_key');
      await request(baseUrl)
        .get('/v1/merchant')
        .set('Authorization', `Bearer ${owner.key}`)
        .expect(200);
    });
  });

  describe('concurrency', () => {
    // Through the service: over HTTP each request would sign in with the key the other revokes,
    // and a correct 401 could hide the race this is about.
    it.each(rounds)('round %i: revoking the last two keys at once leaves exactly one', async () => {
      const owner = await createMerchantWithKey(app, 'Keys Race Merchant');
      const second = await app.get(ApiKeysService).issue(owner.id);
      const keys = app.get(ApiKeysService);

      const outcomes = await Promise.all([
        keys.revoke(owner.id, owner.keyId),
        keys.revoke(owner.id, second.id),
      ]);

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
        'last_active_key',
        'revoked',
      ]);
      expect(await activeCount(owner.id)).toBe(1);
    });

    it.each(rounds)(
      `round %i: of 5 creates racing for the last free slot, exactly one wins`,
      async () => {
        const owner = await createMerchantWithKey(app, 'Keys Slot Race Merchant');
        for (let index = 2; index < MAX_ACTIVE_API_KEYS; index += 1) {
          await app.get(ApiKeysService).issue(owner.id);
        }

        const responses = await Promise.all(
          Array.from({ length: 5 }, () => as(owner.key).create()),
        );

        expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
        expect(responses.filter((response) => response.status === 409)).toHaveLength(4);
        expect(await activeCount(owner.id)).toBe(MAX_ACTIVE_API_KEYS);
      },
    );
  });
});
