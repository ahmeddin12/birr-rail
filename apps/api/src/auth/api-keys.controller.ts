import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiError } from '../errors/api-error.js';
import type { ApiKey } from '../generated/prisma/client.js';
import {
  type Page,
  type PageQuery,
  decodeCursor,
  pageQuerySchema,
  toPage,
} from '../pagination/cursor.js';
import { ValidQuery } from '../validation/valid-params.js';
import { ApiKeysService } from './api-keys.service.js';
import { CurrentAuth, type RequestAuth } from './authenticated-request.js';

export interface ApiKeyResponse {
  id: string;
  object: 'api_key';
  /** The first characters of the key, enough to tell keys apart. */
  prefix: string;
  /** The key this request came with, directly or through the Console session it opened. */
  current: boolean;
  created_at: string;
  revoked_at: string | null;
  /** Present only in the response that created it. Store it then: it is not shown again. */
  key?: string;
}

const keyIdSchema = z.uuid();

const notFound = () =>
  new ApiError(404, 'not_found_error', 'api_key_not_found', 'No such API key.');

@ApiTags('API keys')
@Controller('v1/api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  async list(
    @CurrentAuth() auth: RequestAuth,
    @ValidQuery(pageQuerySchema) query: PageQuery,
  ): Promise<Page<ApiKeyResponse>> {
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const keys = await this.apiKeys.list(auth.merchantId, cursor, query.limit + 1);
    return toPage(
      keys,
      query.limit,
      (key) => ({ at: key.createdAt, id: key.id }),
      (key) => toResponse(key, auth),
    );
  }

  @Post()
  async create(@CurrentAuth() auth: RequestAuth): Promise<ApiKeyResponse> {
    const issued = await this.apiKeys.issue(auth.merchantId);
    return {
      id: issued.id,
      object: 'api_key',
      prefix: issued.prefix,
      current: false,
      created_at: issued.createdAt.toISOString(),
      revoked_at: null,
      key: issued.key,
    };
  }

  @Post(':id/revoke')
  @HttpCode(200)
  async revoke(@CurrentAuth() auth: RequestAuth, @Param('id') id: string): Promise<ApiKeyResponse> {
    if (!keyIdSchema.safeParse(id).success) {
      throw notFound();
    }
    const outcome = await this.apiKeys.revoke(auth.merchantId, id);
    switch (outcome.kind) {
      case 'not_found':
        throw notFound();
      case 'last_active_key':
        throw new ApiError(
          409,
          'invalid_request_error',
          'last_active_key',
          'This is the only active API key. Create another before revoking it.',
        );
      case 'revoked':
      case 'already_revoked':
        return toResponse(outcome.key, auth);
    }
  }
}

function toResponse(key: ApiKey, auth: RequestAuth): ApiKeyResponse {
  return {
    id: key.id,
    object: 'api_key',
    prefix: key.prefix,
    current: key.id === auth.apiKeyId,
    created_at: key.createdAt.toISOString(),
    revoked_at: key.revokedAt?.toISOString() ?? null,
  };
}
