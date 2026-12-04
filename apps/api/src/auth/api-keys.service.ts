import { Injectable } from '@nestjs/common';
import { ApiError } from '../errors/api-error.js';
import type { ApiKey, Prisma } from '../generated/prisma/client.js';
import { type Cursor, afterCursor } from '../pagination/cursor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { generateApiKey, hashApiKey, isWellFormedApiKey } from './api-key.js';

/** Active keys a merchant may hold at once: enough to rotate, few enough to keep track of. */
export const MAX_ACTIVE_API_KEYS = 10;

export interface IssuedApiKey {
  id: string;
  /** The full key. Return it to the merchant once; it cannot be recovered later. */
  key: string;
  prefix: string;
  createdAt: Date;
}

export interface AuthenticatedKey {
  merchantId: string;
  apiKeyId: string;
}

export type RevokeOutcome =
  | { kind: 'revoked'; key: ApiKey }
  /** Revoked before: nothing changed. */
  | { kind: 'already_revoked'; key: ApiKey }
  | { kind: 'not_found' }
  /** The merchant's only active key: revoking it would lock the merchant out. */
  | { kind: 'last_active_key' };

@Injectable()
export class ApiKeysService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates a key, refusing more than MAX_ACTIVE_API_KEYS. The count and the insert happen under
   * the merchant's row lock, so concurrent requests cannot each see room and together exceed it.
   */
  issue(merchantId: string): Promise<IssuedApiKey> {
    return this.prisma.$transaction(async (tx) => {
      await lockMerchant(tx, merchantId);
      const active = await tx.apiKey.count({ where: { merchantId, revokedAt: null } });
      if (active >= MAX_ACTIVE_API_KEYS) {
        throw new ApiError(
          409,
          'invalid_request_error',
          'too_many_api_keys',
          `A merchant can have at most ${MAX_ACTIVE_API_KEYS} active API keys. Revoke one first.`,
          { max_active_keys: MAX_ACTIVE_API_KEYS },
        );
      }
      const { key, prefix, hash } = generateApiKey();
      const { id, createdAt } = await tx.apiKey.create({
        data: { merchantId, prefix, keyHash: hash },
        select: { id: true, createdAt: true },
      });
      return { id, key, prefix, createdAt };
    });
  }

  /** The owning merchant and key id for an active key; null for unknown and revoked keys alike. */
  async authenticate(key: string): Promise<AuthenticatedKey | null> {
    if (!isWellFormedApiKey(key)) {
      return null;
    }
    const row = await this.prisma.apiKey.findUnique({
      where: { keyHash: hashApiKey(key) },
      select: { id: true, merchantId: true, revokedAt: true },
    });
    return row && row.revokedAt === null ? { merchantId: row.merchantId, apiKeyId: row.id } : null;
  }

  /**
   * Revokes one of the merchant's own keys, never the last active one. Under the merchant's row
   * lock: without it, two requests revoking a merchant's last two keys would each see the other
   * key still active, both succeed, and leave none.
   */
  revoke(merchantId: string, keyId: string): Promise<RevokeOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await lockMerchant(tx, merchantId);
      const key = await tx.apiKey.findFirst({ where: { id: keyId, merchantId } });
      if (key === null) {
        return { kind: 'not_found' };
      }
      if (key.revokedAt !== null) {
        return { kind: 'already_revoked', key };
      }
      const othersActive = await tx.apiKey.count({
        where: { merchantId, revokedAt: null, id: { not: keyId } },
      });
      if (othersActive === 0) {
        return { kind: 'last_active_key' };
      }
      return {
        kind: 'revoked',
        key: await tx.apiKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } }),
      };
    });
  }

  /** The merchant's keys, active and revoked, newest first. */
  list(merchantId: string, cursor: Cursor | null, take: number): Promise<ApiKey[]> {
    return this.prisma.apiKey.findMany({
      where: { merchantId, ...afterCursor(cursor, 'createdAt') },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }
}

/** Serializes changes to one merchant's keys. Held until the transaction ends. */
async function lockMerchant(tx: Prisma.TransactionClient, merchantId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR UPDATE`;
}
