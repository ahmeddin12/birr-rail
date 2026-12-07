import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, Inject, NotFoundException, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator.js';
import { ENV, type Env } from '../config/env.js';
import { ApiError } from '../errors/api-error.js';
import { renderMetrics } from './metrics.js';
import { MetricsService } from './metrics.service.js';

/** Equal-length digests, so the comparison takes the same time however much of it matches. */
function sameSecret(received: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(received), digest(expected));
}

/**
 * For Prometheus, or any scraper that sends the token. Exists only when BIRRRAIL_METRICS_TOKEN
 * is set; the public proxy does not route it either.
 */
@ApiExcludeController()
@Public()
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  async scrape(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const token = this.env.BIRRRAIL_METRICS_TOKEN;
    if (token === undefined) {
      throw new NotFoundException();
    }
    if (!sameSecret(authorization ?? '', `Bearer ${token}`)) {
      throw new ApiError(
        401,
        'authentication_error',
        'invalid_metrics_token',
        'Send the metrics token as "Authorization: Bearer <token>".',
        null,
        { 'WWW-Authenticate': 'Bearer' },
      );
    }
    const text = renderMetrics(await this.metrics.snapshot());
    // Set here, not with @Header: that would also label an error's JSON body as text.
    response.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    return text;
  }
}
