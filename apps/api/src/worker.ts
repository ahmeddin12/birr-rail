// The worker process: the same modules as the API, with no HTTP server. It runs the inbound
// webhook worker, the outbox dispatcher and the scheduled jobs.
// Run (after `pnpm build`): pnpm --filter @birr-rail/api worker. Scale by running more copies.
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { loadLocalEnv } from './config/load-local-env.js';
import { JobScheduler } from './jobs/job-scheduler.js';
import { OutboxDispatcher } from './outbox/outbox-dispatcher.js';
import { WebhookWorker } from './webhooks/webhook-worker.js';

loadLocalEnv();

const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
app.useLogger(app.get(Logger));

const worker = app.get(WebhookWorker);
const dispatcher = app.get(OutboxDispatcher);
const scheduler = app.get(JobScheduler);
worker.start();
dispatcher.start();
scheduler.start();

// Stop both loops first, so the batches in progress finish while the database is connected.
const shutdown = async () => {
  await Promise.all([worker.stop(), dispatcher.stop(), scheduler.stop()]);
  await app.close();
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
