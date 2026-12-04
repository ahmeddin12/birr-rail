import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedKey } from './api-keys.service.js';
import {
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
} from './console-session.js';

export interface OpenedSession {
  /** Goes to the Console once. Only its hash is stored. */
  token: string;
  expiresAt: Date;
}

/**
 * Console sign-ins. A session is opened by exchanging an API key, lasts a fixed time, and works
 * only while that key is active: authenticate() checks the key on every request, so revoking
 * the key ends its sessions at once, with nothing to clean up first.
 */
@Injectable()
export class ConsoleSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * The expiry comes from the database clock, the same clock authenticate() compares it with.
   * No lock is needed against a concurrent revoke of the key: a session opened for a key revoked
   * a moment later never authenticates.
   */
  async open(apiKeyId: string): Promise<OpenedSession> {
    const { token, hash } = generateSessionToken();
    const [row] = await this.prisma.$queryRaw<{ expires_at: Date }[]>`
      INSERT INTO console_sessions (api_key_id, token_hash, expires_at)
      VALUES (${apiKeyId}::uuid, ${hash},
              now() + ${this.env.BIRRRAIL_CONSOLE_SESSION_HOURS}::int * interval '1 hour')
      RETURNING expires_at`;
    if (row === undefined) {
      throw new Error('Opening a Console session returned no row');
    }
    return { token, expiresAt: row.expires_at };
  }

  /** The merchant and key behind a live session; null for unknown, expired and revoked alike. */
  async authenticate(token: string): Promise<AuthenticatedKey | null> {
    if (!isWellFormedSessionToken(token)) {
      return null;
    }
    const [row] = await this.prisma.$queryRaw<{ merchant_id: string; api_key_id: string }[]>`
      SELECT k.merchant_id, k.id AS api_key_id
      FROM console_sessions s
      JOIN api_keys k ON k.id = s.api_key_id
      WHERE s.token_hash = ${hashSessionToken(token)}
        AND s.expires_at > now()
        AND k.revoked_at IS NULL`;
    return row === undefined ? null : { merchantId: row.merchant_id, apiKeyId: row.api_key_id };
  }

  /** Signs out: the token stops working at once. Closing an unknown token changes nothing. */
  async close(token: string): Promise<void> {
    await this.prisma.consoleSession.deleteMany({ where: { tokenHash: hashSessionToken(token) } });
  }
}
