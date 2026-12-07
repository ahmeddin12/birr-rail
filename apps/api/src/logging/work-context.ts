import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * What the code running now is doing, for its log lines. Set for each HTTP request, each queued
 * event a worker handles and each scheduled job run; read by the logger's mixin, so every line
 * written meanwhile carries the ids without any call passing them along.
 */
export interface WorkContext {
  /** The request that started this work: req_…, or job_… for a scheduled job's run. */
  requestId?: string;
  paymentId?: string;
}

export const REQUEST_ID_HEADER = 'Request-Id';

const storage = new AsyncLocalStorage<WorkContext>();

/** Runs `work` with its own context; whatever it starts, sync or async, sees that context. */
export function runWithWorkContext<T>(context: WorkContext, work: () => T): T {
  return storage.run({ ...context }, work);
}

export function workContext(): WorkContext | undefined {
  return storage.getStore();
}

/** Names the payment the current work is about, for the rest of that work only. */
export function setWorkPayment(paymentId: string): void {
  const context = storage.getStore();
  if (context !== undefined) context.paymentId = paymentId;
}

/** The fields the logger adds to every line. */
export function logContextFields(): { request_id?: string; payment_id?: string } {
  const context = storage.getStore();
  return {
    ...(context?.requestId === undefined ? {} : { request_id: context.requestId }),
    ...(context?.paymentId === undefined ? {} : { payment_id: context.paymentId }),
  };
}

/**
 * The request's id: made here the first time it is asked for, never taken from the client, so
 * log lines cannot be spoofed or collided. Also sent back in the Request-Id header.
 */
export function assignRequestId(request: IncomingMessage, response: ServerResponse): string {
  if (typeof request.id === 'string') return request.id;
  const id = `req_${randomUUID()}`;
  request.id = id;
  response.setHeader(REQUEST_ID_HEADER, id);
  return id;
}
