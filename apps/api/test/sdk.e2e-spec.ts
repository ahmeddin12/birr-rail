import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  AuthenticationError,
  BirrRailError,
  Client,
  IdempotencyError,
  InvalidRequestError,
  NotFoundError,
  WebhookSignatureError,
  constructEvent,
} from '@birr-rail/sdk';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutboxDispatcher } from '../src/outbox/outbox-dispatcher.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { bootApp } from './support/app.js';
import { type TestMerchant, createMerchantWithKey } from './support/fixtures.js';
import { tarballFiles } from './support/tarball.js';
import { WebhookReceiver } from './support/webhook-receiver.js';

const SDK_DIR = resolve(import.meta.dirname, '../../../packages/sdk');

/** What the SDK throws, so a test can look at it. */
async function failure(promise: Promise<unknown>): Promise<BirrRailError> {
  const error: unknown = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(BirrRailError);
  return error as BirrRailError;
}

/**
 * Runs npm or pnpm. On Windows they are .cmd scripts, which Node only starts through a shell;
 * the arguments here are temp paths and fixed flags, nothing with spaces.
 */
function packageManager(command: 'npm' | 'pnpm', args: string[], cwd: string): void {
  execFileSync(command, args, {
    cwd,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Runs a Node script and returns what it printed. Never synchronously: the API it may call
 * runs in this process, and a blocked event loop would leave the script waiting forever.
 */
async function node(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const { stdout } = await promisify(execFile)(process.execPath, args, { cwd, env });
  return stdout;
}

describe('The SDK against the real API', () => {
  let app: INestApplication<Server>;
  let baseUrl: string;
  let prisma: PrismaService;
  const receiver = new WebhookReceiver();

  /** A merchant with its own client, so each test sees only its own payments. */
  const merchantClient = async (name: string, fetch?: typeof globalThis.fetch) => {
    const merchant = await createMerchantWithKey(app, name);
    return { merchant, birrRail: new Client({ apiKey: merchant.key, baseUrl, fetch }) };
  };

  const reference = () => `order-${randomUUID()}`;

  beforeAll(async () => {
    await receiver.start();
    // The merchant's webhook endpoint below is the local receiver.
    app = await bootApp({ envOverrides: { BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true' } });
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await receiver.stop();
  });

  it('creates a payment, retrieves it, and finds it by its reference', async () => {
    const { birrRail } = await merchantClient('SDK Merchant 1');
    const merchantReference = reference();

    const created = await birrRail.payments.create({
      amount_minor: 45_050,
      merchant_reference: merchantReference,
      metadata: { cart_items: 3 },
    });

    expect(created).toMatchObject({
      object: 'payment',
      status: 'pending',
      amount_minor: 45_050,
      currency: 'ETB',
      provider: 'sandbox',
      merchant_reference: merchantReference,
      metadata: { cart_items: 3 },
    });
    expect(created.checkout_url).toMatch(/^http/);
    await expect(birrRail.payments.retrieve(created.id)).resolves.toEqual(created);
    await expect(
      birrRail.payments.list({ merchant_reference: merchantReference }),
    ).resolves.toEqual({ object: 'list', data: [created], has_more: false, next_cursor: null });
  });

  it('pages through payments with the cursor, newest first', async () => {
    const { birrRail } = await merchantClient('SDK Merchant 2');
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push((await birrRail.payments.create({ amount_minor: 1_000 + index })).id);
    }

    const first = await birrRail.payments.list({ limit: 2 });
    expect(first.has_more).toBe(true);
    const second = await birrRail.payments.list({ limit: 2, cursor: first.next_cursor ?? '' });
    expect(second).toMatchObject({ has_more: false, next_cursor: null });

    expect([...first.data, ...second.data].map((payment) => payment.id)).toEqual(ids.toReversed());
  });

  it('retries a create whose answer was lost, with the same key, and makes one payment', async () => {
    // The API creates the payment and answers; the answer never arrives. Only a retry with
    // the same Idempotency-Key is safe: it gets the stored answer instead of a second payment.
    const keys: (string | undefined)[] = [];
    let answersToLose = 1;
    const losingFetch: typeof globalThis.fetch = async (input, init) => {
      keys.push((init?.headers as Record<string, string> | undefined)?.['Idempotency-Key']);
      const response = await fetch(input, init);
      if (answersToLose > 0) {
        answersToLose -= 1;
        await response.arrayBuffer();
        throw new TypeError('fetch failed (the answer was lost on the way back)');
      }
      return response;
    };
    const { merchant, birrRail } = await merchantClient('SDK Merchant 3', losingFetch);
    const merchantReference = reference();

    const payment = await birrRail.payments.create({
      amount_minor: 45_050,
      merchant_reference: merchantReference,
    });

    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    const stored = await prisma.payment.findMany({
      where: { merchantId: merchant.id, merchantReference },
    });
    expect(stored.map((row) => row.id)).toEqual([payment.id]);
  });

  it('refuses the same key with a different request, instead of replaying it', async () => {
    const { birrRail } = await merchantClient('SDK Merchant 4');
    await birrRail.payments.create({ amount_minor: 45_050 }, { idempotencyKey: 'order-1042' });

    const error = await failure(
      birrRail.payments.create({ amount_minor: 99_900 }, { idempotencyKey: 'order-1042' }),
    );

    expect(error).toBeInstanceOf(IdempotencyError);
    expect(error).toMatchObject({
      status: 422,
      code: 'idempotency_key_reused',
      idempotencyKey: 'order-1042',
    });
  });

  describe('errors', () => {
    /** A fetch that remembers the Request-Id of each answer. */
    const requestIds: (string | null)[] = [];
    const recordingFetch: typeof globalThis.fetch = async (input, init) => {
      const response = await fetch(input, init);
      requestIds.push(response.headers.get('request-id'));
      return response;
    };

    it('another merchant’s payment is not found, with the request id the API sent', async () => {
      const { birrRail: other } = await merchantClient('SDK Merchant 5');
      const theirs = await other.payments.create({ amount_minor: 45_050 });
      const { birrRail } = await merchantClient('SDK Merchant 6', recordingFetch);

      const error = await failure(birrRail.payments.retrieve(theirs.id));

      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ status: 404, code: 'payment_not_found' });
      expect(error.requestId).toBe(requestIds.at(-1));
      expect(error.requestId).toEqual(expect.any(String));
    });

    it('an invalid request says what is wrong, and is not retried', async () => {
      const { birrRail } = await merchantClient('SDK Merchant 7', recordingFetch);
      const before = requestIds.length;

      const error = await failure(birrRail.payments.create({ amount_minor: 0 }));

      expect(error).toBeInstanceOf(InvalidRequestError);
      expect(error).toMatchObject({ status: 400, code: 'validation_failed' });
      expect(error.details).not.toBeNull();
      expect(requestIds.length - before).toBe(1);
    });

    it('an unknown key is an AuthenticationError', async () => {
      const birrRail = new Client({ apiKey: `brk_test_${'x'.repeat(43)}`, baseUrl });
      const error = await failure(birrRail.payments.list());
      expect(error).toBeInstanceOf(AuthenticationError);
      expect(error.status).toBe(401);
    });
  });

  it('refunds part of a succeeded payment', async () => {
    const { birrRail } = await merchantClient('SDK Merchant 8');
    const payment = await birrRail.payments.create({ amount_minor: 45_050 });
    await prisma.sandboxCharge.update({
      where: { txRef: payment.id },
      data: { status: 'succeeded' },
    });
    await app.get(PaymentsService).transition(payment.id, 'succeeded', 'test');

    const refund = await birrRail.refunds.create({
      payment_id: payment.id,
      amount_minor: 10_000,
      reason: 'One item returned',
    });

    expect(refund).toMatchObject({
      object: 'refund',
      payment_id: payment.id,
      amount_minor: 10_000,
      reason: 'One item returned',
    });
    expect(['pending', 'succeeded']).toContain(refund.status);
  });

  it('verifies a real delivery from the dispatcher, and only with this merchant’s secret', async () => {
    const { merchant, birrRail } = await merchantClient('SDK Merchant 9');
    const secretOf = async (key: string) => {
      const response = await fetch(`${baseUrl}/v1/merchant/webhook-endpoint`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: `http://127.0.0.1:${String(receiver.port)}/hooks` }),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { secret: string }).secret;
    };
    const secret = await secretOf(merchant.key);
    const otherSecret = await secretOf((await createMerchantWithKey(app, 'SDK Merchant 10')).key);
    // Events other test files left behind have no reachable endpoint: finish them, so the
    // dispatcher sends only this test's.
    await prisma.$executeRaw`
      UPDATE outbox_events SET status = 'no_endpoint', finished_at = now()
      WHERE status = 'pending'`;

    const payment = await birrRail.payments.create({ amount_minor: 45_050 });
    await app.get(PaymentsService).transition(payment.id, 'succeeded', 'test');
    const dispatcher = app.get(OutboxDispatcher);
    while ((await dispatcher.runOnce()) > 0) {
      // deliver everything due
    }

    const delivery = receiver.received.find(
      (received) =>
        received.body.includes('"payment.succeeded"') && received.body.includes(payment.id),
    );
    if (delivery === undefined) throw new Error('payment.succeeded was not delivered');
    const signature = delivery.headers['birr-rail-signature'];

    const event = constructEvent(delivery.body, signature, secret);

    expect(event.type).toBe('payment.succeeded');
    expect(event.data.object).toMatchObject({ id: payment.id, status: 'succeeded' });
    expect(event.id).toBe(delivery.headers['birr-rail-event-id']);
    expect(() => constructEvent(delivery.body, signature, otherSecret)).toThrow(
      WebhookSignatureError,
    );
  });

  describe('the published package', () => {
    let workdir: string;
    let tarball: string;
    let consumer: string;

    beforeAll(() => {
      workdir = mkdtempSync(join(tmpdir(), 'birr-rail-sdk-'));
      // pnpm pack, as publishing uses pnpm: it replaces workspace: versions in package.json.
      packageManager('pnpm', ['pack', '--pack-destination', workdir], SDK_DIR);
      const [file] = readdirSync(workdir).filter((name) => name.endsWith('.tgz'));
      if (file === undefined) throw new Error('pnpm pack made no tarball');
      tarball = join(workdir, file);

      consumer = join(workdir, 'consumer');
      mkdirSync(consumer);
      writeFileSync(
        join(consumer, 'package.json'),
        JSON.stringify({ name: 'clean-consumer', private: true, type: 'module' }),
      );
      packageManager(
        'npm',
        ['install', tarball, '--no-audit', '--no-fund', '--ignore-scripts'],
        consumer,
      );
    }, 120_000);

    afterAll(() => {
      rmSync(workdir, { recursive: true, force: true });
    });

    it('holds only the build, the README, the LICENSE and the CHANGELOG', () => {
      expect(tarballFiles(tarball).toSorted()).toEqual([
        'package/CHANGELOG.md',
        'package/LICENSE',
        'package/README.md',
        'package/dist/index.cjs',
        'package/dist/index.d.cts',
        'package/dist/index.d.mts',
        'package/dist/index.mjs',
        'package/package.json',
      ]);
    });

    it('installs into an empty folder with nothing else, and loads as ESM and as CommonJS', async () => {
      const installed = readdirSync(join(consumer, 'node_modules')).filter(
        (name) => !name.startsWith('.'),
      );
      expect(installed).toEqual(['@birr-rail']);
      const manifest = readFileSync(
        join(consumer, 'node_modules/@birr-rail/sdk/package.json'),
        'utf8',
      );
      expect(manifest).not.toMatch(/workspace:|catalog:/);

      const check =
        "if (typeof sdk.Client !== 'function' || typeof sdk.constructEvent !== 'function') " +
        "throw new Error('missing exports'); console.log(sdk.VERSION)";
      const esm = await node(
        ['--input-type=module', '-e', `import * as sdk from '@birr-rail/sdk'; ${check}`],
        consumer,
      );
      const cjs = await node(
        ['--input-type=commonjs', '-e', `const sdk = require('@birr-rail/sdk'); ${check}`],
        consumer,
      );
      const { version } = JSON.parse(readFileSync(join(SDK_DIR, 'package.json'), 'utf8')) as {
        version: string;
      };
      expect(esm.trim()).toBe(version);
      expect(cjs.trim()).toBe(version);
    });

    it('runs the README example, unchanged, against the API', async () => {
      const readme = readFileSync(join(SDK_DIR, 'README.md'), 'utf8');
      const example =
        /<!-- example:start -->\s*```js\r?\n([\s\S]*?)```\s*<!-- example:end -->/.exec(readme)?.[1];
      if (example === undefined) throw new Error('README has no marked example');
      writeFileSync(join(consumer, 'example.mjs'), example);
      const merchant: TestMerchant = await createMerchantWithKey(app, 'SDK README Merchant');

      const output = await node(['example.mjs'], consumer, {
        ...process.env,
        BIRRRAIL_API_KEY: merchant.key,
        BIRRRAIL_API_URL: baseUrl,
      });

      const [firstLine = '', secondLine = ''] = output.trim().split(/\r?\n/);
      const [id = '', status] = firstLine.split(' ');
      expect(status).toBe('pending');
      expect(secondLine).toMatch(/^Send the customer to http/);
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id } });
      expect(stored).toMatchObject({ merchantId: merchant.id, merchantReference: 'order-1042' });
    });
  });
});
