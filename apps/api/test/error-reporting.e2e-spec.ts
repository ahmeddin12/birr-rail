import type { Server } from 'node:http';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Public } from '../src/auth/public.decorator.js';
import { ApiError } from '../src/errors/api-error.js';
import { ERROR_REPORTER, type ErrorReporter } from '../src/errors/error-reporter.js';
import { bootApp } from './support/app.js';

@Public()
@Controller('test-only/errors')
class FailingController {
  @Get('unexpected')
  unexpected(): never {
    throw new Error('a bug');
  }

  @Get('on-purpose')
  onPurpose(): never {
    throw new ApiError(409, 'invalid_request_error', 'payment_not_refundable', 'Not now.');
  }
}

describe('Error reporting', () => {
  let app: INestApplication<Server>;
  const reported: unknown[] = [];
  const reporter: ErrorReporter = {
    report: (error) => {
      reported.push(error);
    },
    flush: () => Promise.resolve(),
  };

  beforeAll(async () => {
    app = await bootApp({
      controllers: [FailingController],
      providers: [{ token: ERROR_REPORTER, value: reporter }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    reported.length = 0;
  });

  it('reports an unexpected failure, and answers with the generic 500', async () => {
    const response = await request(app.getHttpServer()).get('/test-only/errors/unexpected');
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ error: { code: 'internal_error' } });
    expect(reported).toEqual([new Error('a bug')]);
  });

  it('does not report errors the API returns on purpose', async () => {
    await request(app.getHttpServer()).get('/test-only/errors/on-purpose').expect(409);
    await request(app.getHttpServer()).get('/v1/payments').expect(401);
    await request(app.getHttpServer()).get('/no-such-route').expect(404);
    expect(reported).toEqual([]);
  });
});
