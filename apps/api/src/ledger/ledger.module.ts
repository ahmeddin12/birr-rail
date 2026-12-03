import { Global, Module } from '@nestjs/common';
import { LedgerService } from './ledger.service.js';

/** Global: postings happen inside other modules' transactions (payments now, refunds next). */
@Global()
@Module({ providers: [LedgerService], exports: [LedgerService] })
export class LedgerModule {}
