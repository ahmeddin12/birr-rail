// The webhook worker process: the same modules as the API, with no HTTP server.
// Run (after `pnpm build`): pnpm --filter @birr-rail/api worker. Scale by running more copies.
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { loadLocalEnv } from './config/load-local-env.js';
import { WebhookWorker } from './webhooks/webhook-worker.js';

loadLocalEnv();

const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
app.useLogger(app.get(Logger));

const worker = app.get(WebhookWorker);
worker.start();

// Stop the worker first, so the batch in progress finishes while the database is still connected.
const shutdown = async () => {
  await worker.stop();
  await app.close();
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
