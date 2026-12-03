import { describe, expect, it } from 'vitest';
import { InvalidWebhookError, ProviderUnavailableError } from './provider.js';
import {
  SANDBOX_SIGNATURE_HEADER,
  type SandboxCharge,
  SandboxProvider,
  type SandboxStore,
  type SandboxWebhookEvent,
  signSandboxWebhook,
} from './sandbox.js';

const SECRET = 'sandbox-webhook-secret-0123456789abcdef';
const NOW = 1_800_000_000;
const TX_REF = '7d1f6f6e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';

/** In memory: these tests cover the provider's logic. The API stores charges in Postgres. */
class MemoryStore implements SandboxStore {
  readonly charges = new Map<string, SandboxCharge>();
  failing = false;

  create(charge: Omit<SandboxCharge, 'status'>): Promise<void> {
    if (this.failing) return Promise.reject(new Error('connection refused'));
    this.charges.set(charge.txRef, { ...charge, status: 'pending' });
    return Promise.resolve();
  }

  find(txRef: string): Promise<SandboxCharge | null> {
    if (this.failing) return Promise.reject(new Error('connection refused'));
    return Promise.resolve(this.charges.get(txRef) ?? null);
  }
}

function sandboxWith(store = new MemoryStore()) {
  const sandbox = new SandboxProvider({
    checkoutBaseUrl: 'http://localhost:3000/sandbox/checkout',
    slowDelayMs: 60,
    webhookSecret: SECRET,
    store,
    now: () => NOW,
  });
  return { sandbox, store };
}

const input = (metadata: Record<string, unknown> = {}) => ({
  txRef: TX_REF,
  amountMinor: 45_050,
  returnUrl: null,
  metadata,
});

describe('SandboxProvider.createPayment', () => {
  it('creates a checkout by default, keyed by our payment id, and records the charge', async () => {
    const { sandbox, store } = sandboxWith();
    const result = await sandbox.createPayment(input());
    expect(result).toEqual({
      kind: 'created',
      providerRef: expect.stringMatching(/^sbx_[0-9a-f-]{36}$/) as string,
      checkoutUrl: `http://localhost:3000/sandbox/checkout/${TX_REF}`,
    });
    expect(store.charges.get(TX_REF)).toEqual({
      txRef: TX_REF,
      amountMinor: 45_050,
      status: 'pending',
      behavior: 'succeed',
      returnUrl: null,
    });
  });

  it('gives every checkout its own provider reference', async () => {
    const { sandbox } = sandboxWith();
    const [first, second] = await Promise.all([
      sandbox.createPayment(input()),
      sandbox.createPayment(input()),
    ]);
    expect(first).not.toEqual(second);
  });

  it.each(['duplicate_webhook', 'out_of_order', 'never_confirms'])(
    'creates a checkout and remembers webhook behaviour %s for the checkout page',
    async (behavior) => {
      const { sandbox, store } = sandboxWith();
      expect(await sandbox.createPayment(input({ sandbox_behavior: behavior }))).toMatchObject({
        kind: 'created',
      });
      expect(store.charges.get(TX_REF)?.behavior).toBe(behavior);
    },
  );

  it('declines definitively with sandbox_behavior=decline, recording nothing', async () => {
    const { sandbox, store } = sandboxWith();
    expect(await sandbox.createPayment(input({ sandbox_behavior: 'decline' }))).toMatchObject({
      kind: 'rejected',
      code: 'sandbox_declined',
    });
    expect(store.charges.size).toBe(0);
  });

  it('throws ProviderUnavailableError, an unknown outcome, with sandbox_behavior=unavailable', async () => {
    const { sandbox } = sandboxWith();
    await expect(
      sandbox.createPayment(input({ sandbox_behavior: 'unavailable' })),
    ).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('records the charge, then waits before answering, with sandbox_behavior=slow', async () => {
    const { sandbox, store } = sandboxWith();
    const started = performance.now();
    const pending = sandbox.createPayment(input({ sandbox_behavior: 'slow' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.charges.has(TX_REF)).toBe(true);
    const result = await pending;
    expect(performance.now() - started).toBeGreaterThanOrEqual(50);
    expect(result.kind).toBe('created');
  });

  it('rejects an unknown behaviour instead of guessing', async () => {
    const { sandbox } = sandboxWith();
    expect(await sandbox.createPayment(input({ sandbox_behavior: 'explode' }))).toMatchObject({
      kind: 'rejected',
      code: 'sandbox_unknown_behavior',
    });
  });

  it('reports an unknown outcome when its own records are unreachable', async () => {
    const store = new MemoryStore();
    store.failing = true;
    const { sandbox } = sandboxWith(store);
    await expect(sandbox.createPayment(input())).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('SandboxProvider.verifyPayment', () => {
  it('reports the recorded charge as a test-mode ETB payment', async () => {
    const { sandbox, store } = sandboxWith();
    store.charges.set(TX_REF, {
      txRef: TX_REF,
      amountMinor: 45_050,
      status: 'succeeded',
      behavior: 'succeed',
      returnUrl: null,
    });

    expect(await sandbox.verifyPayment(TX_REF)).toEqual({
      kind: 'found',
      txRef: TX_REF,
      status: 'succeeded',
      amountMinor: 45_050,
      currency: 'ETB',
      live: false,
    });
  });

  it('reports a charge it never created as not found', async () => {
    const { sandbox } = sandboxWith();
    expect(await sandbox.verifyPayment(TX_REF)).toEqual({ kind: 'not_found' });
  });

  it('reports an unknown answer when its records are unreachable', async () => {
    const store = new MemoryStore();
    store.failing = true;
    const { sandbox } = sandboxWith(store);
    await expect(sandbox.verifyPayment(TX_REF)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('SandboxProvider.parseWebhook', () => {
  const event: SandboxWebhookEvent = {
    id: 'sbx_evt_1',
    type: 'charge.succeeded',
    created_at: '2027-01-15T08:00:00.000Z',
    data: { tx_ref: TX_REF, status: 'succeeded' },
  };
  const { sandbox } = sandboxWith();
  const deliver = (body: string, signature: string) =>
    sandbox.parseWebhook({
      headers: { [SANDBOX_SIGNATURE_HEADER]: signature },
      rawBody: Buffer.from(body),
    });

  it('accepts a webhook signed by signSandboxWebhook and returns its ids', () => {
    const { body, signature } = signSandboxWebhook(event, SECRET, NOW);
    expect(deliver(body, signature)).toEqual({
      eventId: 'sbx_evt_1',
      eventType: 'charge.succeeded',
      txRef: TX_REF,
    });
  });

  it('refuses a replay older than the tolerance', () => {
    const { body, signature } = signSandboxWebhook(event, SECRET, NOW - 301);
    expect(() => deliver(body, signature)).toThrow(InvalidWebhookError);
  });

  it('refuses a body edited after signing', () => {
    const { body, signature } = signSandboxWebhook(event, SECRET, NOW);
    expect(() => deliver(body.replace('sbx_evt_1', 'sbx_evt_2'), signature)).toThrow(
      expect.objectContaining({ reason: 'signature' }),
    );
  });

  it('refuses a webhook signed with another secret', () => {
    const { body, signature } = signSandboxWebhook(event, 'not-the-secret', NOW);
    expect(() => deliver(body, signature)).toThrow(
      expect.objectContaining({ reason: 'signature' }),
    );
  });

  it('refuses a missing signature', () => {
    expect(() =>
      sandbox.parseWebhook({ headers: {}, rawBody: Buffer.from(JSON.stringify(event)) }),
    ).toThrow(expect.objectContaining({ reason: 'signature' }));
  });

  it('refuses a correctly signed body that is not a sandbox event', () => {
    const { body, signature } = signSandboxWebhook(
      {
        id: '',
        type: 'charge.succeeded',
        created_at: '',
        data: { tx_ref: TX_REF, status: 'succeeded' },
      },
      SECRET,
      NOW,
    );
    expect(() => deliver(body, signature)).toThrow(expect.objectContaining({ reason: 'payload' }));
  });
});
