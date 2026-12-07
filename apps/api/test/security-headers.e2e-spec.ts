import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp } from './support/app.js';

const API_POLICY =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

describe('Security headers', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    app = await bootApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['/health', '/v1/payments', '/no-such-route'])(
    '%s: nothing may load, frame or sniff it, and the server does not say what it runs',
    async (path) => {
      const response = await request(app.getHttpServer()).get(path);
      expect(response.headers).toMatchObject({
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': API_POLICY,
      });
      expect(response.headers).not.toHaveProperty('x-powered-by');
    },
  );

  it('keeps payment data out of every cache, even on an error', async () => {
    const response = await request(app.getHttpServer()).get('/v1/payments').expect(401);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('lets the API reference run its own scripts, and nothing else', async () => {
    const response = await request(app.getHttpServer()).get('/docs/').expect(200);
    const policy = response.headers['content-security-policy'] as string;
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('unsafe-eval');
  });

  it('leaves the Sandbox checkout page its own policy', async () => {
    const response = await request(app.getHttpServer()).get('/sandbox/checkout/no-such-charge');
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  });

  // The Console and the demo shop call the API from their servers, never from a browser, so no
  // other site's page may read the API's answers.
  it('allows no cross-origin reads: no CORS headers, not even to a preflight', async () => {
    const read = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', 'https://elsewhere.example');
    const preflight = await request(app.getHttpServer())
      .options('/v1/payments')
      .set('Origin', 'https://elsewhere.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization');
    for (const response of [read, preflight]) {
      expect(response.headers).not.toHaveProperty('access-control-allow-origin');
      expect(response.headers).not.toHaveProperty('access-control-allow-headers');
    }
  });

  it('refuses a body over 100 kB before reading it into anything', async () => {
    const response = await request(app.getHttpServer())
      .post('/v1/payments')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ amount_minor: 100, metadata: { note: 'x'.repeat(110_000) } }));
    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ error: { code: 'payload_too_large' } });
  });
});
