import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../errors/api-error.js';
import { RateLimits, rateLimitedError } from '../rate-limit/rate-limits.js';
import { ApiKeysService } from './api-keys.service.js';
import type { AuthenticatedRequest } from './authenticated-request.js';
import { parseBearerToken } from './api-key.js';
import { isWellFormedSessionToken } from './console-session.js';
import { ConsoleSessionsService } from './console-sessions.service.js';
import { IS_PUBLIC } from './public.decorator.js';

/** HTTP requires a 401 to say which authentication scheme to use. */
const CHALLENGE = { 'WWW-Authenticate': 'Bearer' };

/**
 * Registered globally: a route is protected unless explicitly marked @Public(). Accepts an API
 * key, or a Console session token, which the Console server sends on the signed-in person's
 * behalf. Both resolve to the same merchant scope.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeysService,
    private readonly sessions: ConsoleSessionsService,
    private readonly limits: RateLimits,
  ) {}

  /** Spends one of the merchant's requests, or refuses with how long to wait. */
  private withinLimit(merchantId: string): true {
    const result = this.limits.perMerchant.take(merchantId);
    if (!result.allowed) throw rateLimitedError(result.retryAfterSeconds);
    return true;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization;
    if (header === undefined) {
      throw new ApiError(
        401,
        'authentication_error',
        'missing_api_key',
        'No API key provided. Send it as "Authorization: Bearer <key>".',
        null,
        CHALLENGE,
      );
    }

    const token = parseBearerToken(header);
    if (token !== null && isWellFormedSessionToken(token)) {
      const session = await this.sessions.authenticate(token);
      if (session === null) {
        // One message for unknown, expired, signed-out and revoked-key sessions alike.
        throw new ApiError(
          401,
          'authentication_error',
          'invalid_session',
          'The Console session has expired or ended. Sign in again.',
          null,
          CHALLENGE,
        );
      }
      request.auth = { ...session, via: 'console_session' };
      return this.withinLimit(session.merchantId);
    }

    const key = token === null ? null : await this.apiKeys.authenticate(token);
    if (key === null) {
      // One message for malformed, unknown and revoked keys: callers learn nothing about which.
      throw new ApiError(
        401,
        'authentication_error',
        'invalid_api_key',
        'The API key is invalid or has been revoked.',
        null,
        CHALLENGE,
      );
    }

    request.auth = { ...key, via: 'api_key' };
    return this.withinLimit(key.merchantId);
  }
}
