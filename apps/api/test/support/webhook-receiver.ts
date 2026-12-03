import { type IncomingHttpHeaders, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedWebhook {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A stand-in for a merchant's server: records every request and answers as a test decides. */
export class WebhookReceiver {
  readonly received: ReceivedWebhook[] = [];
  /** Status and extra headers for the nth request (0-based). Default: 200. */
  respond: (index: number) => { status: number; headers?: Record<string, string> } = () => ({
    status: 200,
  });
  private server: Server | undefined;
  port = 0;

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const index = this.received.length;
        this.received.push({
          path: request.url ?? '',
          headers: request.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        const { status, headers } = this.respond(index);
        response.writeHead(status, headers).end('ok');
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server?.close(() => {
        resolve();
      }),
    );
  }

  /** Requests carrying one event id: more than one means the event was delivered again. */
  deliveriesOf(eventId: string): ReceivedWebhook[] {
    return this.received.filter((request) => request.headers['birr-rail-event-id'] === eventId);
  }
}
