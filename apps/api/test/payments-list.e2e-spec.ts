import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiErrorBody } from '../src/errors/api-error.js';
import type { PaymentStatus } from '../src/generated/prisma/enums.js';
import type { Page } from '../src/pagination/cursor.js';
import type { PaymentResponse } from '../src/payments/payment.response.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

describe('GET /v1/payments', () => {
  let app: INestApplication<Server>;
  let prisma: PrismaService;

  const list = (merchant: TestMerchant, query = '') =>
    request(app.getHttpServer())
      .get(`/v1/payments${query}`)
      .set('Authorization', `Bearer ${merchant.key}`);
  const ids = async (merchant: TestMerchant, query = '') =>
    ((await list(merchant, query).expect(200)).body as Page<PaymentResponse>).data.map(
      (payment) => payment.id,
    );
  const errorOf = (response: { body: unknown }) => (response.body as ApiErrorBody).error;

  /** A payment with exactly the given fields. Listing only reads, so a direct insert is enough. */
  const payment = async (
    merchant: TestMerchant,
    fields: { status?: PaymentStatus; createdAt?: string; reference?: string } = {},
  ) =>
    (
      await prisma.payment.create({
        data: {
          merchantId: merchant.id,
          amountMinor: 45_050n,
          provider: 'sandbox',
          status: fields.status ?? 'pending',
          merchantReference: fields.reference ?? null,
          ...(fields.createdAt === undefined ? {} : { createdAt: new Date(fields.createdAt) }),
        },
      })
    ).id;

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("lists the merchant's own payments, newest first, with the provider's reference", async () => {
    const merchant = await createMerchantWithKey(app, 'List Merchant');
    const other = await createMerchantWithKey(app, 'List Other Merchant');
    const older = await payment(merchant, { createdAt: '2026-12-01T10:00:00.000Z' });
    const newer = await payment(merchant, { createdAt: '2026-12-02T10:00:00.000Z' });
    await prisma.payment.update({ where: { id: newer }, data: { providerRef: 'sbx_ref_1' } });
    await payment(other);

    const page = (await list(merchant).expect(200)).body as Page<PaymentResponse>;

    expect(page.data.map((item) => item.id)).toEqual([newer, older]);
    expect(page.data[0]).toMatchObject({ object: 'payment', provider_ref: 'sbx_ref_1' });
    expect(page).toMatchObject({ object: 'list', has_more: false, next_cursor: null });
  });

  it('filters by status', async () => {
    const merchant = await createMerchantWithKey(app, 'List Status Merchant');
    const failed = await payment(merchant, { status: 'failed' });
    await payment(merchant, { status: 'succeeded' });

    expect(await ids(merchant, '?status=failed')).toEqual([failed]);
  });

  it('filters by creation time: created_from inclusive, created_to exclusive', async () => {
    const merchant = await createMerchantWithKey(app, 'List Dates Merchant');
    const atStart = await payment(merchant, { createdAt: '2026-12-01T21:00:00.000Z' });
    const inside = await payment(merchant, { createdAt: '2026-12-02T09:00:00.000Z' });
    await payment(merchant, { createdAt: '2026-12-02T21:00:00.000Z' });
    await payment(merchant, { createdAt: '2026-12-01T20:59:59.999Z' });

    // One day in Addis Ababa (UTC+3), given with its offset.
    const day = `?created_from=${encodeURIComponent('2026-12-02T00:00:00+03:00')}&created_to=${encodeURIComponent('2026-12-03T00:00:00+03:00')}`;

    expect(await ids(merchant, day)).toEqual([inside, atStart]);
  });

  it('finds a payment by the exact merchant_reference, not by part of it', async () => {
    const merchant = await createMerchantWithKey(app, 'List Reference Merchant');
    const order = await payment(merchant, { reference: 'order-1042' });
    await payment(merchant, { reference: 'order-10420' });

    expect(await ids(merchant, '?merchant_reference=order-1042')).toEqual([order]);
    expect(await ids(merchant, '?merchant_reference=order-104')).toEqual([]);
  });

  it('pages through payments sharing one timestamp, each exactly once, keeping the filter', async () => {
    const merchant = await createMerchantWithKey(app, 'List Paging Merchant');
    const succeeded = new Set<string>();
    for (let index = 0; index < 25; index += 1) {
      const status = index % 5 === 0 ? 'failed' : 'succeeded';
      const id = await payment(merchant, { status, createdAt: '2026-12-03T12:00:00.000Z' });
      if (status === 'succeeded') succeeded.add(id);
    }

    const seen: string[] = [];
    let query = '?status=succeeded&limit=7';
    for (;;) {
      const page = (await list(merchant, query).expect(200)).body as Page<PaymentResponse>;
      seen.push(...page.data.map((item) => item.id));
      if (page.next_cursor === null) break;
      query = `?status=succeeded&limit=7&cursor=${page.next_cursor}`;
    }

    expect(seen).toHaveLength(succeeded.size);
    expect(new Set(seen)).toEqual(succeeded);
  });

  it.each([
    ['an unknown status', '?status=paid'],
    ['a time without a zone', '?created_from=2026-12-02T00:00:00'],
    [
      'created_to not after created_from',
      '?created_from=2026-12-02T00:00:00Z&created_to=2026-12-02T00:00:00Z',
    ],
    ['an unknown parameter', '?sort=amount'],
    ['a limit over 100', '?limit=101'],
  ])('answers 400 for %s', async (_label, query) => {
    const merchant = await createMerchantWithKey(app, 'List Invalid Merchant');
    expect(errorOf(await list(merchant, query).expect(400)).type).toBe('invalid_request_error');
  });

  it('answers 400 invalid_cursor for a cursor it did not issue', async () => {
    const merchant = await createMerchantWithKey(app, 'List Cursor Merchant');
    expect(errorOf(await list(merchant, '?cursor=garbage').expect(400)).code).toBe(
      'invalid_cursor',
    );
  });
});
