import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { ApiKeysController } from './api-keys.controller.js';
import { ApiKeysService } from './api-keys.service.js';
import { AuthGuard } from './auth.guard.js';
import { ConsoleSessionsController } from './console-sessions.controller.js';
import { ConsoleSessionsService } from './console-sessions.service.js';

@Module({
  imports: [MerchantsModule],
  controllers: [ApiKeysController, ConsoleSessionsController],
  providers: [ApiKeysService, ConsoleSessionsService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [ApiKeysService, ConsoleSessionsService],
})
export class AuthModule {}
