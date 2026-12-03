// The worker process: the same modules as the API, with no HTTP server. It runs the inbound
// webhook worker and the outbox dispatcher.
// Run (after `pnpm build`): pnpm --filter @birr-rail/api worker. Scale by running more copies.
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { loadLocalEnv } from './config/load-local-env.js';
import { OutboxDispatcher } from './outbox/outbox-dispatcher.js';
import { WebhookWorker } from './webhooks/webhook-worker.js';

loadLocalEnv();

const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
app.useLogger(app.get(Logger));

const worker = app.get(WebhookWorker);
const dispatcher = app.get(OutboxDispatcher);
worker.start();
dispatcher.start();

// Stop both loops first, so the batches in progress finish while the database is connected.
const shutdown = async () => {
  await Promise.all([worker.stop(), dispatcher.stop()]);
  await app.close();
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
