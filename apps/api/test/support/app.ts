import type { Server } from 'node:http';
import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../../src/app.setup.js';
import { ENV, parseEnv } from '../../src/config/env.js';

export interface BootOptions {
  envOverrides?: Record<string, string>;
  /** Test-only controllers, for exercising cross-cutting behaviour without adding real routes. */
  controllers?: Type[];
  /** Replacements for real providers, e.g. a fake DNS resolver. */
  providers?: { token: unknown; value: unknown }[];
}

/** Boots the real AppModule exactly like main.ts does, against the guarded test database. */
export async function bootApp(options: BootOptions = {}): Promise<INestApplication<Server>> {
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(ENV)
    .useValue(parseEnv({ ...process.env, ...options.envOverrides }));
  for (const { token, value } of options.providers ?? []) {
    builder = builder.overrideProvider(token).useValue(value);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<Server>>(APP_OPTIONS);
  configureApp(app);
  await app.init();
  return app;
}
