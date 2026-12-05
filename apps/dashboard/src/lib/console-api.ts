import 'server-only';
import { ApiCallError, callApi } from './api';
import type {
  ApiKey,
  CappedList,
  ConsoleSession,
  Merchant,
  Page,
  Payment,
  PaymentQuery,
  PaymentStatusChange,
  ProviderWebhook,
  ReconciliationItem,
  ReconciliationRun,
  Refund,
  WebhookEndpoint,
  WebhookEvent,
} from './api-types';

// One function per API call the Console makes. Typed here, once, so pages never cast.

/** "?a=1&b=2" from the values that are set. */
function query(params: Record<string, string | undefined>): string {
  const set = Object.entries(params).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '',
  );
  return set.length === 0 ? '' : `?${new URLSearchParams(set).toString()}`;
}

/** The answer, or null when the API says 404: the page then shows its own not-found. */
async function orNull(call: Promise<unknown>): Promise<unknown> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof ApiCallError && error.status === 404) return null;
    throw error;
  }
}

const segment = (value: string) => encodeURIComponent(value);

export async function getMerchant(): Promise<Merchant> {
  return (await callApi('/v1/merchant')) as Merchant;
}

/** Exchanges an API key for a session. Throws ApiCallError (invalid_api_key) for a bad key. */
export async function openSession(apiKey: string): Promise<ConsoleSession> {
  return (await callApi('/v1/console/sessions', {
    method: 'POST',
    credential: apiKey,
  })) as ConsoleSession;
}

export async function closeSession(token: string): Promise<void> {
  await callApi('/v1/console/sessions/current', { method: 'DELETE', credential: token });
}

export async function listPayments(filters: PaymentQuery): Promise<Page<Payment>> {
  return (await callApi(`/v1/payments${query({ limit: '25', ...filters })}`)) as Page<Payment>;
}

export async function getPayment(paymentId: string): Promise<Payment | null> {
  return (await orNull(callApi(`/v1/payments/${segment(paymentId)}`))) as Payment | null;
}

export interface PaymentActivity {
  history: CappedList<PaymentStatusChange>;
  providerWebhooks: CappedList<ProviderWebhook>;
  webhookEvents: CappedList<WebhookEvent>;
  refunds: CappedList<Refund>;
}

/** Everything recorded about one payment, fetched in parallel. */
export async function getPaymentActivity(paymentId: string): Promise<PaymentActivity> {
  const base = `/v1/payments/${segment(paymentId)}`;
  const [history, providerWebhooks, webhookEvents, refunds] = await Promise.all([
    callApi(`${base}/history`),
    callApi(`${base}/provider-webhooks`),
    callApi(`${base}/webhook-events`),
    callApi(`${base}/refunds`),
  ]);
  return {
    history: history as CappedList<PaymentStatusChange>,
    providerWebhooks: providerWebhooks as CappedList<ProviderWebhook>,
    webhookEvents: webhookEvents as CappedList<WebhookEvent>,
    refunds: refunds as CappedList<Refund>,
  };
}

export async function listWebhookEvents(filters: {
  status?: string;
  cursor?: string;
}): Promise<Page<WebhookEvent>> {
  return (await callApi(
    `/v1/outbox/events${query({ limit: '25', ...filters })}`,
  )) as Page<WebhookEvent>;
}

export async function getWebhookEvent(eventId: string): Promise<WebhookEvent | null> {
  return (await orNull(callApi(`/v1/outbox/events/${segment(eventId)}`))) as WebhookEvent | null;
}

/** Queues a dead or undelivered event again. Throws ApiCallError (event_not_retryable, 404). */
export async function retryWebhookEvent(eventId: string): Promise<void> {
  await callApi(`/v1/outbox/${segment(eventId)}/retry`, { method: 'POST' });
}

export async function listReconciliationRuns(cursor?: string): Promise<Page<ReconciliationRun>> {
  return (await callApi(
    `/v1/reconciliation/runs${query({ limit: '25', cursor })}`,
  )) as Page<ReconciliationRun>;
}

export async function listReconciliationItems(
  runId: string,
  cursor?: string,
): Promise<Page<ReconciliationItem> | null> {
  return (await orNull(
    callApi(`/v1/reconciliation/runs/${segment(runId)}/items${query({ limit: '50', cursor })}`),
  )) as Page<ReconciliationItem> | null;
}

export async function listApiKeys(cursor?: string): Promise<Page<ApiKey>> {
  return (await callApi(`/v1/api-keys${query({ limit: '50', cursor })}`)) as Page<ApiKey>;
}

/** The answer carries the full key, once. */
export async function createApiKey(): Promise<ApiKey> {
  return (await callApi('/v1/api-keys', { method: 'POST' })) as ApiKey;
}

/** Throws ApiCallError (last_active_key, api_key_not_found). */
export async function revokeApiKey(keyId: string): Promise<ApiKey> {
  return (await callApi(`/v1/api-keys/${segment(keyId)}/revoke`, { method: 'POST' })) as ApiKey;
}

export async function getWebhookEndpoint(): Promise<WebhookEndpoint | null> {
  return (await orNull(callApi('/v1/merchant/webhook-endpoint'))) as WebhookEndpoint | null;
}

/** Throws ApiCallError (webhook_url_rejected, with details.reason) for a URL the API refuses. */
export async function saveWebhookEndpoint(
  url: string,
  rotateSecret: boolean,
): Promise<WebhookEndpoint> {
  return (await callApi('/v1/merchant/webhook-endpoint', {
    method: 'PUT',
    body: { url, rotate_secret: rotateSecret },
  })) as WebhookEndpoint;
}

export async function sendTestEvent(): Promise<WebhookEvent> {
  return (await callApi('/v1/merchant/webhook-endpoint/test', {
    method: 'POST',
  })) as WebhookEvent;
}
