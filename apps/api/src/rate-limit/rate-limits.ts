import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { ENV, type Env } from '../config/env.js';
import { ApiError, toErrorBody } from '../errors/api-error.js';
import { requestIdOf } from '../logging/request-id.js';
import { RateLimiter, type TakeResult } from './rate-limiter.js';

/** The answer when an allowance runs out. The SDK waits Retry-After and tries again. */
export function rateLimitedError(retryAfterSeconds: number): ApiError {
  return new ApiError(
    429,
    'rate_limit_error',
    'rate_limited',
    'Too many requests. Wait as many seconds as Retry-After says, then try again.',
    { retry_after_seconds: retryAfterSeconds },
    { 'Retry-After': String(retryAfterSeconds) },
  );
}

/** Health checks and metrics: monitoring must never be throttled. */
const UNLIMITED = new Set(['/health', '/ready', '/metrics']);

/** The API's allowances, one set per process. */
@Injectable()
export class RateLimits implements OnApplicationShutdown {
  /** Every request from one client address. */
  readonly perIp: RateLimiter;
  /** Console sign-in attempts from one address: API keys are long, but not worth guessing at. */
  readonly signInPerIp: RateLimiter;
  /** Authenticated requests for one merchant, whichever key or address they come from. */
  readonly perMerchant: RateLimiter;
  private readonly sweeper: NodeJS.Timeout;

  constructor(@Inject(ENV) env: Env) {
    this.perIp = new RateLimiter(env.BIRRRAIL_RATE_LIMIT_PER_IP);
    this.signInPerIp = new RateLimiter(env.BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP);
    this.perMerchant = new RateLimiter(env.BIRRRAIL_RATE_LIMIT_PER_MERCHANT);
    // unref: a timer must not keep a process alive that is otherwise done.
    this.sweeper = setInterval(() => {
      for (const limiter of [this.perIp, this.signInPerIp, this.perMerchant]) limiter.sweep();
    }, 60_000).unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.sweeper);
  }

  /** Express middleware for the per-address limits. It runs before routing and authentication. */
  byClientAddress(): (request: Request, response: Response, next: NextFunction) => void {
    return (request, response, next) => {
      if (UNLIMITED.has(request.path)) {
        next();
        return;
      }
      // With BIRRRAIL_TRUST_PROXY_HOPS set, Express takes this from X-Forwarded-For.
      const address = request.ip ?? 'unknown';
      let result: TakeResult = this.perIp.take(address);
      if (result.allowed && request.method === 'POST' && request.path === '/v1/console/sessions') {
        result = this.signInPerIp.take(address);
      }
      if (result.allowed) {
        next();
        return;
      }
      const error = rateLimitedError(result.retryAfterSeconds);
      for (const [name, value] of Object.entries(error.headers)) response.setHeader(name, value);
      response.status(error.status).json(toErrorBody(error, requestIdOf(request)));
    };
  }
}
