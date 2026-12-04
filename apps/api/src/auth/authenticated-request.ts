import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** How a request proved who it is. */
export interface RequestAuth {
  merchantId: string;
  /** The key used, directly or to open the Console session. */
  apiKeyId: string;
  via: 'api_key' | 'console_session';
}

export type AuthenticatedRequest = Request & { auth?: RequestAuth };

function authOf(context: ExecutionContext): RequestAuth {
  const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (auth === undefined) {
    // A programming error (route marked @Public but reading the merchant), so a 500 is right.
    throw new Error('Authentication read on a route that is not authenticated');
  }
  return auth;
}

/**
 * The id of the merchant that owns the request's API key or Console session. Every query on a
 * merchant's resources must be scoped by this value.
 */
export const CurrentMerchant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string => authOf(context).merchantId,
);

/** The whole authentication, for the few routes that care how the caller signed in. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestAuth => authOf(context),
);
