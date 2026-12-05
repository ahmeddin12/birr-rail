import { Controller, Delete, HttpCode, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ApiError } from '../errors/api-error.js';
import { type MerchantResponse, toMerchantResponse } from '../merchants/merchant.response.js';
import { MerchantsService } from '../merchants/merchants.service.js';
import { parseBearerToken } from './api-key.js';
import {
  type AuthenticatedRequest,
  CurrentAuth,
  type RequestAuth,
} from './authenticated-request.js';
import { ConsoleSessionsService } from './console-sessions.service.js';

export interface ConsoleSessionResponse {
  object: 'console_session';
  /** Send as "Authorization: Bearer <token>". Shown once; keep it server-side, in an httpOnly cookie. */
  token: string;
  expires_at: string;
  merchant: MerchantResponse;
}

/**
 * Sign-in for the Birr Rail Console. The Console server calls these on a person's behalf; the
 * browser never talks to the API directly.
 */
// For the Birr Rail Console only, not for merchants' code.
@ApiExcludeController()
@Controller('v1/console/sessions')
export class ConsoleSessionsController {
  constructor(
    private readonly sessions: ConsoleSessionsService,
    private readonly merchants: MerchantsService,
  ) {}

  /**
   * Exchanges the API key in the Authorization header for a session. Only a key may sign in:
   * a session that could open sessions could keep itself alive forever.
   */
  @Post()
  async open(@CurrentAuth() auth: RequestAuth): Promise<ConsoleSessionResponse> {
    if (auth.via !== 'api_key') {
      throw new ApiError(
        403,
        'permission_error',
        'api_key_required',
        'Sign in with an API key, not a Console session.',
      );
    }
    const session = await this.sessions.open(auth.apiKeyId);
    const merchant = await this.merchants.findOrThrow(auth.merchantId);
    return {
      object: 'console_session',
      token: session.token,
      expires_at: session.expiresAt.toISOString(),
      merchant: toMerchantResponse(merchant),
    };
  }

  /** Signs out the session this request came with. */
  @Delete('current')
  @HttpCode(204)
  async close(
    @CurrentAuth() auth: RequestAuth,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    const token = parseBearerToken(request.headers.authorization ?? '');
    if (auth.via !== 'console_session' || token === null) {
      throw new ApiError(
        403,
        'permission_error',
        'console_session_required',
        'Only a Console session can sign out. API keys are revoked instead.',
      );
    }
    await this.sessions.close(token);
  }
}
