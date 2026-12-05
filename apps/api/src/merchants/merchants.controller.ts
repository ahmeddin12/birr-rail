import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentMerchant } from '../auth/authenticated-request.js';
import { type MerchantResponse, toMerchantResponse } from './merchant.response.js';
import { MerchantsService } from './merchants.service.js';

@ApiTags('Merchant')
@Controller('v1/merchant')
export class MerchantsController {
  constructor(private readonly merchants: MerchantsService) {}

  /** The merchant the request's key or Console session belongs to. */
  @Get()
  async get(@CurrentMerchant() merchantId: string): Promise<MerchantResponse> {
    return toMerchantResponse(await this.merchants.findOrThrow(merchantId));
  }
}
