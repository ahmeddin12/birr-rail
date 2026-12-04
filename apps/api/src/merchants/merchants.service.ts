import { Injectable } from '@nestjs/common';
import type { Merchant } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface MerchantSummary {
  id: string;
  name: string;
}

@Injectable()
export class MerchantsService {
  constructor(private readonly prisma: PrismaService) {}

  create(name: string): Promise<MerchantSummary> {
    return this.prisma.merchant.create({ data: { name }, select: { id: true, name: true } });
  }

  /**
   * For an authenticated merchant, which always exists: merchants are never deleted, and keys
   * reference them with ON DELETE RESTRICT. A miss is a bug, so it throws (a 500).
   */
  findOrThrow(id: string): Promise<Merchant> {
    return this.prisma.merchant.findUniqueOrThrow({ where: { id } });
  }
}
