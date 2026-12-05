import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  apiErrorBodySchema,
  createPaymentRequestSchema,
  createRefundRequestSchema,
  paymentPageSchema,
  paymentSchema,
  refundSchema,
} from '@birr-rail/shared';
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject, OperationObject } from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

/** What the document should say about a schema, in the form @nestjs/swagger writes it. */
const asDocumented = (schema: z.ZodType, io: 'input' | 'output') =>
  z.toJSONSchema(schema, { target: 'openapi-3.0', io });

describe('The OpenAPI document', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let document: OpenAPIObject;
  let merchant: TestMerchant;

  const operations = (): [string, OperationObject][] =>
    Object.entries(document.paths).flatMap(([path, item]) =>
      METHODS.flatMap((method) => {
        const operation = item[method];
        return operation === undefined ? [] : [[`${method.toUpperCase()} ${path}`, operation]];
      }),
    ) as [string, OperationObject][];

  const operation = (name: string): OperationObject => {
    const found = operations().find(([key]) => key === name)?.[1];
    if (found === undefined) throw new Error(`${name} is not documented`);
    return found;
  };

  /** The JSON schema of an operation's request body or of one of its responses. */
  const bodySchema = (name: string) =>
    (operation(name).requestBody as { content: Record<string, { schema: unknown }> }).content[
      'application/json'
    ]?.schema;
  const responseSchema = (name: string, status: string) =>
    (operation(name).responses[status] as { content: Record<string, { schema: unknown }> }).content[
      'application/json'
    ]?.schema;

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${merchant.key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await bootApp();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    merchant = await createMerchantWithKey(app, 'OpenAPI Merchant');
    // No API key: the document is public, like the source it describes.
    const response = await fetch(`${baseUrl}/docs/openapi.json`);
    expect(response.status).toBe(200);
    document = (await response.json()) as OpenAPIObject;
  });

  afterAll(async () => {
    await app.close();
  });

  it('is OpenAPI 3.0 and says plainly that this is a sandbox', () => {
    expect(document.openapi).toMatch(/^3\.0\./);
    expect(document.info.title).toBe('Birr Rail API (sandbox)');
    expect(document.info.description).toMatch(/Sandbox only\./);
  });

  it('is browsable at /docs', async () => {
    const response = await fetch(`${baseUrl}/docs`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/html/);
  });

  it('lists the merchant API, and not the provider webhooks, the Sandbox checkout or Console sign-in', () => {
    const documented = operations()
      .map(([name]) => name)
      .toSorted();
    expect(documented).toEqual(
      [
        'GET /v1/api-keys',
        'POST /v1/api-keys',
        'POST /v1/api-keys/{id}/revoke',
        'GET /v1/merchant',
        'POST /v1/payments',
        'GET /v1/payments',
        'GET /v1/payments/{id}',
        'GET /v1/payments/{id}/history',
        'GET /v1/payments/{id}/provider-webhooks',
        'GET /v1/payments/{id}/webhook-events',
        'GET /v1/payments/{id}/refunds',
        'POST /v1/payments/{id}/refunds',
        'PUT /v1/merchant/webhook-endpoint',
        'GET /v1/merchant/webhook-endpoint',
        'POST /v1/merchant/webhook-endpoint/test',
        'GET /v1/outbox/events',
        'GET /v1/outbox/events/{id}',
        'POST /v1/outbox/{id}/retry',
        'GET /v1/reconciliation/runs',
        'GET /v1/reconciliation/runs/{id}/items',
        'GET /health',
        'GET /ready',
      ].toSorted(),
    );
  });

  it('shows request bodies from the very schemas the API validates them with', () => {
    expect(bodySchema('POST /v1/payments')).toEqual(
      asDocumented(createPaymentRequestSchema, 'input'),
    );
    expect(bodySchema('POST /v1/payments/{id}/refunds')).toEqual(
      asDocumented(createRefundRequestSchema, 'input'),
    );
  });

  it('shows the payment list filters as query parameters', () => {
    const parameters = operation('GET /v1/payments').parameters as {
      name: string;
      in: string;
      schema: unknown;
    }[];
    expect(parameters.map(({ name, in: where }) => `${where}:${name}`)).toEqual([
      'query:limit',
      'query:cursor',
      'query:status',
      'query:created_from',
      'query:created_to',
      'query:merchant_reference',
    ]);
    expect(parameters.find(({ name }) => name === 'status')?.schema).toMatchObject({
      enum: ['created', 'pending', 'succeeded', 'failed', 'expired', 'refunded'],
    });
  });

  it('requires an Idempotency-Key on every request that creates a payment or refund', () => {
    for (const name of ['POST /v1/payments', 'POST /v1/payments/{id}/refunds']) {
      expect(operation(name).parameters).toContainEqual(
        expect.objectContaining({ in: 'header', name: 'Idempotency-Key', required: true }),
      );
    }
  });

  it('gives every operation the error body, and asks for an API key everywhere but health', () => {
    expect(document.security).toEqual([{ api_key: [] }]);
    expect(document.components?.securitySchemes?.api_key).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    expect(document.components?.schemas?.Error).toEqual(asDocumented(apiErrorBodySchema, 'output'));
    for (const [name, documented] of operations()) {
      expect(documented.responses.default, name).toMatchObject({
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      });
      const isHealth = name === 'GET /health' || name === 'GET /ready';
      expect(documented.security, name).toEqual(isHealth ? [] : undefined);
    }
  });

  describe('describes what the API really sends', () => {
    it('a created, retrieved and listed payment', async () => {
      expect(responseSchema('POST /v1/payments', '201')).toEqual(
        asDocumented(paymentSchema, 'output'),
      );
      expect(responseSchema('GET /v1/payments', '200')).toEqual(
        asDocumented(paymentPageSchema, 'output'),
      );

      const created = await call('POST', '/v1/payments', {
        amount_minor: 45_050,
        merchant_reference: 'order-1042',
        metadata: { cart_items: 3, gift: false, note: null },
      });
      expect(created.status).toBe(201);
      const payment = paymentSchema.parse(await created.json());
      paymentSchema.parse(await (await call('GET', `/v1/payments/${payment.id}`)).json());
      paymentPageSchema.parse(await (await call('GET', '/v1/payments')).json());
    });

    it('a refund', async () => {
      expect(responseSchema('POST /v1/payments/{id}/refunds', '201')).toEqual(
        asDocumented(refundSchema, 'output'),
      );
      const { id } = paymentSchema.parse(
        await (await call('POST', '/v1/payments', { amount_minor: 45_050 })).json(),
      );
      const prisma = app.get(PrismaService);
      await prisma.sandboxCharge.update({ where: { txRef: id }, data: { status: 'succeeded' } });
      await app.get(PaymentsService).transition(id, 'succeeded', 'test');

      const refunded = await call('POST', `/v1/payments/${id}/refunds`, { amount_minor: 1_000 });
      expect(refunded.status).toBe(201);
      refundSchema.parse(await refunded.json());
    });

    it('an error', async () => {
      const response = await call('GET', `/v1/payments/${randomUUID()}`);
      expect(response.status).toBe(404);
      apiErrorBodySchema.parse(await response.json());
    });
  });
});
