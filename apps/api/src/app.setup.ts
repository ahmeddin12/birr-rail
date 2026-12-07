import type { IncomingMessage, ServerResponse } from 'node:http';
import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { securityHeaders } from './http/security-headers.js';
import { assignRequestId, runWithWorkContext } from './logging/work-context.js';
import { setUpOpenApi } from './openapi/openapi.js';

/** Shared by main.ts and the e2e tests so tests boot the app exactly like production does. */
export const APP_OPTIONS: NestApplicationOptions = {
  // Webhook signatures must be verified against the exact bytes received, not re-serialized JSON.
  rawBody: true,
  // Hold startup logs until pino is attached, so every line is structured JSON.
  bufferLogs: true,
};

export function configureApp(app: INestApplication): void {
  // "X-Powered-By: Express" tells an attacker which exploits to try, and nobody else anything.
  (app.getHttpAdapter().getInstance() as { disable(setting: string): void }).disable(
    'x-powered-by',
  );
  // First of all middleware: everything a request does, logs included, runs in its context.
  app.use((request: IncomingMessage, response: ServerResponse, next: () => void) => {
    runWithWorkContext({ requestId: assignRequestId(request, response) }, next);
  });
  app.use(securityHeaders);
  app.useLogger(app.get(Logger));
  setUpOpenApi(app);
}
