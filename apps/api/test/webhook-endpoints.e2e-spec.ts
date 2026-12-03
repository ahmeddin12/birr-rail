import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENV, type Env } from '../src/config/env.js';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { WebhookEndpointResponse } from '../src/outbox/webhook-endpoints.controller.js';
import { deriveSigningSecret } from '../src/outbox/signing-secret.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { FakeDns } from './support/fake-dns.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;
const endpointOf = (response: { body: unknown }) => response.body as WebhookEndpointResponse;

describe('PUT and GET /v1/merchant/webhook-endpoint', () => {
  let app: INestApplication<Server>;
  let signingKey: string;
  let prisma: PrismaService;

  const put = (merchant: TestMerchant, body: object) =>
    request(app.getHttpServer())
      .put('/v1/merchant/webhook-endpoint')
      .set('Authorization', `Bearer ${merchant.key}`)
      .send(body);

  const get = (merchant: TestMerchant) =>
    request(app.getHttpServer())
      .get('/v1/merchant/webhook-endpoint')
      .set('Authorization', `Bearer ${merchant.key}`);

  beforeAll(async () => {
    app = await bootApp({ providers: [new FakeDns().provider] });
    signingKey = app.get<Env>(ENV).BIRRRAIL_WEBHOOK_SIGNING_KEY;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates the endpoint and shows the signing secret once', async () => {
    const merchant = await createMerchantWithKey(app, 'Endpoint Merchant 1');

    const created = endpointOf(
      await put(merchant, { url: 'https://shop.example/hooks' }).expect(200),
    );

    expect(created).toEqual({
      object: 'webhook_endpoint',
      url: 'https://shop.example/hooks',
      secret_version: 1,
      secret: deriveSigningSecret(signingKey, merchant.id, 1),
      created_at: expect.any(String) as string,
      updated_at: expect.any(String) as string,
    });
    expect(endpointOf(await get(merchant).expect(200))).not.toHaveProperty('secret');
  });

  it('changes the URL without issuing a new secret, and rotates only when asked', async () => {
    const merchant = await createMerchantWithKey(app, 'Endpoint Merchant 2');
    const first = endpointOf(await put(merchant, { url: 'https://shop.example/a' }).expect(200));

    const moved = endpointOf(await put(merchant, { url: 'https://shop.example/b' }).expect(200));
    expect(moved).toMatchObject({ url: 'https://shop.example/b', secret_version: 1 });
    expect(moved).not.toHaveProperty('secret');

    const rotated = endpointOf(
      await put(merchant, { url: 'https://shop.example/b', rotate_secret: true }).expect(200),
    );
    expect(rotated.secret_version).toBe(2);
    expect(rotated.secret).toBe(deriveSigningSecret(signingKey, merchant.id, 2));
    expect(rotated.secret).not.toBe(first.secret);
  });

  it('never stores the secret: the row holds only its version', async () => {
    const merchant = await createMerchantWithKey(app, 'Endpoint Merchant 3');
    const { secret } = endpointOf(await put(merchant, { url: 'https://shop.example/hooks' }));

    const row = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { merchantId: merchant.id },
    });
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it('answers 404 before an endpoint is set, and scopes everything by merchant', async () => {
    const owner = await createMerchantWithKey(app, 'Endpoint Owner');
    const other = await createMerchantWithKey(app, 'Endpoint Other');
    expect(errorOf(await get(owner).expect(404)).code).toBe('webhook_endpoint_not_found');

    await put(owner, { url: 'https://shop.example/owner' }).expect(200);

    expect(errorOf(await get(other).expect(404)).code).toBe('webhook_endpoint_not_found');
    expect(endpointOf(await get(owner).expect(200)).url).toBe('https://shop.example/owner');
  });

  it('requires an API key', async () => {
    await request(app.getHttpServer())
      .put('/v1/merchant/webhook-endpoint')
      .send({ url: 'https://shop.example/hooks' })
      .expect(401);
  });

  it.each<[string, string]>([
    ['http://shop.example/hooks', 'https_required'],
    ['https://user:pass@shop.example/hooks', 'credentials_in_url'],
    ['https://nowhere.example/hooks', 'unresolvable'],
    ['https://internal.example/hooks', 'private_address'],
    ['https://metadata.example/latest/meta-data', 'private_address'],
    ['https://127.0.0.1/hooks', 'private_address'],
    ['https://[::1]/hooks', 'private_address'],
    ['https://169.254.169.254/latest/meta-data', 'private_address'],
  ])('refuses %s (%s) and stores nothing', async (url, reason) => {
    const merchant = await createMerchantWithKey(app, `Refused ${reason}`);

    const response = await put(merchant, { url }).expect(400);

    expect(errorOf(response)).toMatchObject({
      type: 'invalid_request_error',
      code: 'webhook_url_rejected',
      details: { reason },
    });
    expect(await prisma.webhookEndpoint.count({ where: { merchantId: merchant.id } })).toBe(0);
  });

  it('validates the body before anything else', async () => {
    const merchant = await createMerchantWithKey(app, 'Endpoint Bad Body');
    const response = await put(merchant, { url: 'ftp://shop.example' }).expect(400);
    expect(errorOf(response).code).toBe('validation_failed');
  });

  // Two "first" requests at once must create one endpoint and issue the secret once.
  it.each(Array.from({ length: 20 }, (_, index) => index + 1))(
    'round %i: 10 concurrent first requests create one endpoint and issue one secret',
    async (round) => {
      const merchant = await createMerchantWithKey(app, `Endpoint Race ${round}`);

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, index) =>
          put(merchant, { url: `https://shop.example/race-${index}` }),
        ),
      );

      expect(responses.map((response) => response.status)).toEqual(Array(10).fill(200));
      expect(
        responses.filter((response) => endpointOf(response).secret !== undefined),
      ).toHaveLength(1);
      expect(await prisma.webhookEndpoint.count({ where: { merchantId: merchant.id } })).toBe(1);
    },
  );
});

describe('webhook endpoints in development mode (private targets allowed)', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    app = await bootApp({
      envOverrides: { BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' },
      providers: [new FakeDns().provider],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a plain-http localhost URL, e.g. the demo shop', async () => {
    const merchant = await createMerchantWithKey(app, 'Dev Endpoint Merchant');
    await request(app.getHttpServer())
      .put('/v1/merchant/webhook-endpoint')
      .set('Authorization', `Bearer ${merchant.key}`)
      .send({ url: 'http://127.0.0.1:4000/hooks' })
      .expect(200);
  });
});
