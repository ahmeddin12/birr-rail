// The API's response shapes the Console reads. Amounts are integer santim. The public objects
// come from the contract the API itself is typed against; the Console-only ones below are
// mirrored from apps/api.

export {
  type ApiErrorBody,
  PAYMENT_STATUSES,
  type Page,
  type Payment,
  type PaymentStatus,
  type Refund,
} from '@birr-rail/shared/api-types';

import type { PaymentStatus } from '@birr-rail/shared/api-types';

export interface Merchant {
  id: string;
  object: 'merchant';
  name: string;
  created_at: string;
}

export interface ConsoleSession {
  object: 'console_session';
  token: string;
  expires_at: string;
  merchant: Merchant;
}

/** GET /v1/payments filters. Times carry a zone; created_to is exclusive. */
export interface PaymentQuery {
  status?: string;
  created_from?: string;
  created_to?: string;
  merchant_reference?: string;
  cursor?: string;
}

/** A short list that belongs to one resource, returned whole up to the API's cap. */
export interface CappedList<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
}

export interface PaymentStatusChange {
  object: 'payment_status_change';
  from_status: PaymentStatus;
  to_status: PaymentStatus;
  reason: string;
  version: number;
  created_at: string;
}

export interface ProviderWebhook {
  id: string;
  object: 'provider_webhook';
  provider: string;
  event_type: string;
  status: 'received' | 'processed' | 'dead';
  outcome: string | null;
  attempts: number;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
}

export interface DeliveryAttempt {
  attempt: number;
  url: string;
  status_code: number | null;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

export type DeliveryStatus = 'pending' | 'delivered' | 'dead' | 'no_endpoint';

/** A webhook event sent to the merchant, and how its delivery is going. */
export interface WebhookEvent {
  id: string;
  object: 'event';
  type: string;
  payment_id: string | null;
  status: DeliveryStatus;
  attempts: number;
  last_error: string | null;
  next_attempt_at: string | null;
  created_at: string;
  finished_at: string | null;
  deliveries: DeliveryAttempt[];
}

export interface ReconciliationRun {
  id: string;
  object: 'reconciliation_run';
  provider: string;
  status: 'running' | 'completed' | 'failed';
  window_start: string;
  window_end: string;
  started_at: string;
  finished_at: string | null;
  auto_fixed: number;
  flagged: number;
}

export interface ReconciliationItem {
  id: string;
  object: 'reconciliation_item';
  run_id: string;
  payment_id: string | null;
  kind: string;
  resolution: 'auto_fixed' | 'flagged';
  local_status: string | null;
  provider_status: string | null;
  local_amount_minor: number | null;
  created_at: string;
}

export interface ApiKey {
  id: string;
  object: 'api_key';
  prefix: string;
  current: boolean;
  created_at: string;
  revoked_at: string | null;
  /** Only in the answer that created it. */
  key?: string;
}

export interface WebhookEndpoint {
  object: 'webhook_endpoint';
  url: string;
  secret_version: number;
  /** Only in the answer that issued it. */
  secret?: string;
  created_at: string;
  updated_at: string;
}
