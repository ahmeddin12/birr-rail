import { createHash } from 'node:crypto';
import { santimToBirr } from '@birr-rail/shared';
import { z } from 'zod';
import {
  type CreatePaymentInput,
  type CreatePaymentResult,
  InvalidWebhookError,
  type ParsedWebhook,
  type PaymentProvider,
  type ProviderTransaction,
  ProviderUnavailableError,
  type RefundInput,
  type RefundResult,
  type TransactionWindow,
  type VerifyPaymentResult,
  type VerifyRefundResult,
  type WebhookRequest,
} from '../provider.js';
import { hexDigestMatches, hmacSha256Hex } from '../webhook-signature.js';
import { birrToSantim } from './amount.js';

// Sources, checked 2026-12-02 (see docs/DECISIONS.md): developer.chapa.co (accept-payments,
// verify-payments, webhooks) and Chapa's official Laravel SDK, whose validateWebhook() is the
// ground truth for the signature: x-chapa-signature = hex HMAC-SHA256(raw body, webhook secret).

export const CHAPA_PROVIDER = 'chapa';
export const CHAPA_API_BASE_URL = 'https://api.chapa.co/v1';

/** From Chapa's test-mode samples. Confirm against a real test key before relying on it. */
export const CHAPA_TEST_SECRET_KEY_PREFIX = 'CHASECK_TEST-';

/** Birr Rail is sandbox-only: anything but a test key, live or malformed, is refused. */
export function isChapaTestSecretKey(key: string): boolean {
  return (
    key.startsWith(CHAPA_TEST_SECRET_KEY_PREFIX) && key.length > CHAPA_TEST_SECRET_KEY_PREFIX.length
  );
}

export interface ChapaProviderOptions {
  secretKey: string;
  /** The "secret hash" set in Chapa's dashboard. Chapa signs webhooks with it, not with the API key. */
  webhookSecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Replaced in unit tests; production uses the global fetch. */
  fetch?: typeof fetch;
}

const initializeResponse = z.object({
  data: z.object({ checkout_url: z.url({ protocol: /^https?$/ }) }),
});

const verifyResponse = z.object({
  data: z.object({
    tx_ref: z.string(),
    status: z.string(),
    amount: z.union([z.string(), z.number()]),
    currency: z.string(),
    // Missing counts as live, so an unexpected response is refused rather than trusted.
    mode: z.string().optional(),
  }),
});

const webhookBody = z.object({ event: z.string().optional(), tx_ref: z.string().optional() });

const STATUSES = new Map<string, 'pending' | 'succeeded' | 'failed'>([
  ['pending', 'pending'],
  ['success', 'succeeded'],
  ['failed', 'failed'],
]);

// Refunds: unconfirmed against a test account. The docs show POST /refund/<ref> with an optional
// amount and a merchant reference, processed asynchronously (initiated, processing, refunded or
// reversed), and GET /refund/<ref>/verify. Which reference each path takes, and whether test mode
// supports refunds at all, must be checked before relying on this.
const refundResponse = z.object({
  data: z.looseObject({ status: z.string().optional() }).optional(),
});

const verifyRefundResponse = z.object({
  data: z.object({ status: z.string(), amount: z.union([z.string(), z.number()]) }),
});

const REFUND_STATUSES = new Map<string, 'pending' | 'succeeded' | 'failed'>([
  ['initiated', 'pending'],
  ['processing', 'pending'],
  ['pending', 'pending'],
  ['refunded', 'succeeded'],
  ['success', 'succeeded'],
  ['reversed', 'failed'],
  ['failed', 'failed'],
]);

// Transaction list: shape taken from Chapa's official Go SDK (chapa-go data.go), as the docs
// page does not show it. Its Transaction has ref_id but no tx_ref, so items may not be
// matchable to our payments; tx_ref is read when present. Unconfirmed against a test account.
const listedTransaction = z.object({
  status: z.string(),
  ref_id: z.string().optional(),
  tx_ref: z.string().optional(),
  amount: z.union([z.string(), z.number()]),
  currency: z.string(),
});

const transactionsResponse = z.object({
  data: z.object({
    // Items are checked one by one, so one odd item does not discard the whole page.
    transactions: z.array(z.unknown()),
    pagination: z.object({ next_page_url: z.string().nullable().optional() }).optional(),
  }),
});

/** A cap on pages followed, so a provider bug cannot keep a reconciliation run going forever. */
const MAX_LIST_PAGES = 100;

/** Chapa's date filter format: YYYY-MM-DDTHH:mm:ss in UTC. */
const chapaTime = (date: Date) => date.toISOString().slice(0, 19);

/** Chapa in test mode. Talks to Chapa's real API; refuses to be built with a live key. */
export class ChapaProvider implements PaymentProvider {
  readonly name = CHAPA_PROVIDER;

  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetch: typeof fetch;

  constructor(options: ChapaProviderOptions) {
    if (!isChapaTestSecretKey(options.secretKey)) {
      throw new Error(
        `Refusing to use Chapa: the secret key is not a test key (${CHAPA_TEST_SECRET_KEY_PREFIX}…). Birr Rail is sandbox-only.`,
      );
    }
    if (options.webhookSecret === '') {
      throw new Error('Refusing to use Chapa without a webhook secret');
    }
    this.secretKey = options.secretKey;
    this.webhookSecret = options.webhookSecret;
    this.baseUrl = options.baseUrl ?? CHAPA_API_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetch = options.fetch ?? fetch;
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    // Only what Chapa needs. Merchant metadata stays with us: it may hold personal data.
    const { status, body } = await this.call('POST', '/transaction/initialize', {
      amount: santimToBirr(input.amountMinor),
      currency: 'ETB',
      tx_ref: input.txRef,
      ...(input.returnUrl === null ? {} : { return_url: input.returnUrl }),
    });

    if (isSuccess(status)) {
      const parsed = initializeResponse.safeParse(body);
      if (!parsed.success) {
        // It said yes but not where to pay: whether a checkout exists is unknown.
        throw new ProviderUnavailableError(this.name, 'unrecognized initialize response');
      }
      // Chapa assigns its own reference only once the customer pays; verify returns it.
      return { kind: 'created', providerRef: null, checkoutUrl: parsed.data.data.checkout_url };
    }
    if (isTransient(status)) {
      throw new ProviderUnavailableError(this.name, `initialize returned HTTP ${status}`);
    }
    return {
      kind: 'rejected',
      code: `chapa_http_${status}`,
      message: messageOf(body) ?? `Chapa refused the payment (HTTP ${status}).`,
    };
  }

  async verifyPayment(txRef: string): Promise<VerifyPaymentResult> {
    const { status, body } = await this.call(
      'GET',
      `/transaction/verify/${encodeURIComponent(txRef)}`,
    );
    if (status === 404) {
      return { kind: 'not_found' };
    }
    if (!isSuccess(status)) {
      throw new ProviderUnavailableError(this.name, `verify returned HTTP ${status}`);
    }

    const parsed = verifyResponse.safeParse(body);
    if (!parsed.success) {
      throw new ProviderUnavailableError(this.name, 'unrecognized verify response');
    }
    const data = parsed.data.data;
    const mapped = STATUSES.get(data.status);
    if (mapped === undefined) {
      throw new ProviderUnavailableError(
        this.name,
        `unrecognized status ${JSON.stringify(data.status.slice(0, 40))}`,
      );
    }
    let amountMinor: number;
    try {
      amountMinor = birrToSantim(data.amount);
    } catch {
      throw new ProviderUnavailableError(this.name, 'unrecognized amount in verify response');
    }
    return {
      kind: 'found',
      txRef: data.tx_ref,
      status: mapped,
      amountMinor,
      currency: data.currency,
      live: data.mode !== 'test',
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const { status, body } = await this.call('POST', `/refund/${encodeURIComponent(input.txRef)}`, {
      amount: santimToBirr(input.amountMinor),
      // Unique per refund at Chapa, so a retried request cannot refund twice.
      reference: input.refundId,
      ...(input.reason === null ? {} : { reason: input.reason }),
    });
    if (isSuccess(status)) {
      const parsed = refundResponse.safeParse(body);
      if (!parsed.success) {
        throw new ProviderUnavailableError(this.name, 'unrecognized refund response');
      }
      // Chapa processes refunds asynchronously; only an explicit 'refunded' is final.
      const final = REFUND_STATUSES.get(parsed.data.data?.status ?? '') === 'succeeded';
      return { kind: final ? 'succeeded' : 'pending', providerRef: null };
    }
    if (isTransient(status)) {
      throw new ProviderUnavailableError(this.name, `refund returned HTTP ${status}`);
    }
    return {
      kind: 'rejected',
      code: `chapa_http_${status}`,
      message: messageOf(body) ?? `Chapa refused the refund (HTTP ${status}).`,
    };
  }

  async verifyRefund(refundId: string): Promise<VerifyRefundResult> {
    const { status, body } = await this.call(
      'GET',
      `/refund/${encodeURIComponent(refundId)}/verify`,
    );
    if (status === 404) {
      return { kind: 'not_found' };
    }
    if (!isSuccess(status)) {
      throw new ProviderUnavailableError(this.name, `refund verify returned HTTP ${status}`);
    }
    const parsed = verifyRefundResponse.safeParse(body);
    const mapped = parsed.success ? REFUND_STATUSES.get(parsed.data.data.status) : undefined;
    if (!parsed.success || mapped === undefined) {
      throw new ProviderUnavailableError(this.name, 'unrecognized refund verify response');
    }
    let amountMinor: number;
    try {
      amountMinor = birrToSantim(parsed.data.data.amount);
    } catch {
      throw new ProviderUnavailableError(this.name, 'unrecognized amount in refund verify');
    }
    return { kind: 'found', status: mapped, amountMinor };
  }

  async listTransactions(window: TransactionWindow): Promise<ProviderTransaction[]> {
    const query = new URLSearchParams({
      from_date: chapaTime(window.from),
      to_date: chapaTime(window.to),
    });
    let path: string | null = `/transactions?${query.toString()}`;
    const transactions: ProviderTransaction[] = [];
    for (let page = 0; path !== null; page += 1) {
      if (page === MAX_LIST_PAGES) {
        throw new ProviderUnavailableError(this.name, 'transaction list has too many pages');
      }
      const { status, body } = await this.call('GET', path);
      if (!isSuccess(status)) {
        throw new ProviderUnavailableError(this.name, `transactions returned HTTP ${status}`);
      }
      const parsed = transactionsResponse.safeParse(body);
      if (!parsed.success) {
        throw new ProviderUnavailableError(this.name, 'unrecognized transactions response');
      }
      for (const item of parsed.data.data.transactions) {
        const transaction = toTransaction(item);
        if (transaction !== null) transactions.push(transaction);
      }
      path = this.nextPath(parsed.data.data.pagination?.next_page_url);
    }
    return transactions;
  }

  /**
   * The next page's path, if any. The URL comes from Chapa's response, so it is only followed
   * on Chapa's own API: our secret key goes with every request.
   */
  private nextPath(nextPageUrl: string | null | undefined): string | null {
    if (nextPageUrl === null || nextPageUrl === undefined || nextPageUrl === '') {
      return null;
    }
    if (!nextPageUrl.startsWith(`${this.baseUrl}/`)) {
      throw new ProviderUnavailableError(this.name, 'next page is outside the Chapa API');
    }
    return nextPageUrl.slice(this.baseUrl.length);
  }

  /**
   * Accepts only x-chapa-signature, the one header bound to the body. Chapa also sends
   * Chapa-Signature, but that is HMAC(secret, secret): the same value on every webhook, so anyone
   * who sees one could attach it to a forged body. Chapa's docs say either header is enough; we
   * deliberately disagree.
   */
  parseWebhook(request: WebhookRequest): ParsedWebhook {
    const signature = request.headers['x-chapa-signature'];
    if (
      typeof signature !== 'string' ||
      !hexDigestMatches(hmacSha256Hex(this.webhookSecret, request.rawBody), signature)
    ) {
      throw new InvalidWebhookError('signature', 'Missing or invalid x-chapa-signature');
    }

    let json: unknown;
    try {
      json = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new InvalidWebhookError('payload', 'Webhook body is not JSON');
    }
    const parsed = webhookBody.safeParse(json);
    if (!parsed.success) {
      throw new InvalidWebhookError('payload', 'Webhook body is not a JSON object');
    }

    return {
      // Chapa sends no event id, so the hash of the exact bytes stands in for one: a retry that
      // resends the same bytes is a duplicate. One that differs by a byte is processed again,
      // which is safe: processing re-verifies with Chapa and the state machine ignores repeats.
      eventId: createHash('sha256').update(request.rawBody).digest('hex'),
      eventType: parsed.data.event ?? 'unknown',
      txRef: parsed.data.tx_ref ?? null,
    };
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    payload?: object,
  ): Promise<{ status: number; body: unknown }> {
    try {
      const response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          Accept: 'application/json',
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: payload === undefined ? null : JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, body };
    } catch (error) {
      // Timeouts and network errors: the request may or may not have reached Chapa.
      throw new ProviderUnavailableError(this.name, describe(error));
    }
  }
}

const isSuccess = (status: number) => status >= 200 && status < 300;

/** Worth retrying later: Chapa may still act on the request, so it is not a refusal. */
const isTransient = (status: number) => status >= 500 || status === 408 || status === 429;

function messageOf(body: unknown): string | null {
  if (typeof body === 'object' && body !== null && 'message' in body) {
    const { message } = body;
    if (typeof message === 'string') return message.slice(0, 200);
  }
  return null;
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.name === 'TimeoutError' ? 'request timed out' : `${error.name}: ${error.message}`;
  }
  return 'unknown error';
}

/** A listed transaction in normalized form, or null for one that cannot be read. */
function toTransaction(item: unknown): ProviderTransaction | null {
  const parsed = listedTransaction.safeParse(item);
  if (!parsed.success) return null;
  const status = STATUSES.get(parsed.data.status);
  if (status === undefined) return null;
  let amountMinor: number;
  try {
    amountMinor = birrToSantim(parsed.data.amount);
  } catch {
    return null;
  }
  return {
    txRef: parsed.data.tx_ref ?? null,
    providerRef: parsed.data.ref_id ?? null,
    status,
    amountMinor,
    currency: parsed.data.currency,
  };
}
