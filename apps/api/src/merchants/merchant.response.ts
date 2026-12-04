import type { Merchant } from '../generated/prisma/client.js';

export interface MerchantResponse {
  id: string;
  object: 'merchant';
  name: string;
  created_at: string;
}

export function toMerchantResponse(merchant: Merchant): MerchantResponse {
  return {
    id: merchant.id,
    object: 'merchant',
    name: merchant.name,
    created_at: merchant.createdAt.toISOString(),
  };
}
