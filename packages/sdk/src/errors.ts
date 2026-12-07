import type { ApiErrorBody, ApiErrorType } from '@birr-rail/shared/api-types';

export interface BirrRailErrorFields {
  message: string;
  /** The HTTP status, or null when no response arrived. */
  status: number | null;
  type: ApiErrorType | 'connection_error';
  code: string;
  requestId: string | null;
  details: Record<string, unknown> | null;
  idempotencyKey: string | null;
  cause?: unknown;
}

/** Every error this SDK throws for a request. Quote requestId when you report a problem. */
export class BirrRailError extends Error {
  readonly status: number | null;
  readonly type: ApiErrorType | 'connection_error';
  /** Stable and machine-readable, e.g. "idempotency_key_reused". Branch on this, not on message. */
  readonly code: string;
  readonly requestId: string | null;
  readonly details: Record<string, unknown> | null;
  /**
   * The Idempotency-Key the request was sent with, on requests that create something. When the
   * outcome is unknown (a ConnectionError, or a 5xx), retry later with this key: if the first
   * attempt went through, you get its result back instead of a second payment.
   */
  readonly idempotencyKey: string | null;

  constructor(fields: BirrRailErrorFields) {
    super(fields.message, { cause: fields.cause });
    this.name = new.target.name;
    this.status = fields.status;
    this.type = fields.type;
    this.code = fields.code;
    this.requestId = fields.requestId;
    this.details = fields.details;
    this.idempotencyKey = fields.idempotencyKey;
  }
}

/** The request was wrong: a missing or invalid field, an unknown provider, a bad cursor. */
export class InvalidRequestError extends BirrRailError {}

/** The API key is missing, malformed, unknown or revoked. */
export class AuthenticationError extends BirrRailError {}

/** The key is valid but may not do this. */
export class PermissionError extends BirrRailError {}

/** No such object for this merchant. Another merchant's objects are not found either. */
export class NotFoundError extends BirrRailError {}

/** The Idempotency-Key was reused with a different request, or is still in use. */
export class IdempotencyError extends BirrRailError {}

/** Too many requests. The SDK already waited and retried; slow down. */
export class RateLimitError extends BirrRailError {}

/** The API failed. Whether a create went through is unknown: retry with the same key. */
export class ApiError extends BirrRailError {}

/** No response: the network failed or the request timed out. The outcome is unknown. */
export class ConnectionError extends BirrRailError {}

/** The request took longer than timeoutMs. The outcome is unknown. */
export class TimeoutError extends ConnectionError {}

const ERROR_CLASSES: Record<ApiErrorType, typeof BirrRailError> = {
  invalid_request_error: InvalidRequestError,
  authentication_error: AuthenticationError,
  permission_error: PermissionError,
  not_found_error: NotFoundError,
  idempotency_error: IdempotencyError,
  rate_limit_error: RateLimitError,
  api_error: ApiError,
};

function isApiErrorBody(body: unknown): body is ApiErrorBody {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false;
  const { error } = body;
  return (
    typeof error === 'object' &&
    error !== null &&
    'type' in error &&
    typeof error.type === 'string' &&
    Object.hasOwn(ERROR_CLASSES, error.type) &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  );
}

/**
 * The error for a non-2xx response. A body that is not a Birr Rail error (a proxy's HTML page,
 * say) still becomes an error with the status, so callers always get one shape.
 */
export function errorFromResponse(
  status: number,
  body: unknown,
  requestIdHeader: string | null,
  idempotencyKey: string | null,
): BirrRailError {
  if (isApiErrorBody(body)) {
    const ErrorClass = ERROR_CLASSES[body.error.type];
    return new ErrorClass({
      message: body.error.message,
      status,
      type: body.error.type,
      code: body.error.code,
      requestId:
        typeof body.error.request_id === 'string' ? body.error.request_id : requestIdHeader,
      details: body.error.details ?? null,
      idempotencyKey,
    });
  }
  return new ApiError({
    message: `The API answered HTTP ${String(status)} without a Birr Rail error body.`,
    status,
    type: 'api_error',
    code: 'unexpected_response',
    requestId: requestIdHeader,
    details: null,
    idempotencyKey,
  });
}
