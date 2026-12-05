'use server';

import { redirect } from 'next/navigation';
import { ApiCallError } from '@/lib/api';
import { retryWebhookEvent } from '@/lib/console-api';
import { safeReturnTo } from '@/lib/filters';

/** The Console path, with one more query value. */
function withParam(path: string, name: string, value: string): string {
  const url = new URL(path, 'http://console.invalid');
  url.searchParams.set(name, value);
  return `${url.pathname}${url.search}`;
}

/**
 * Queues a dead or undelivered event again, then goes back to the page the button was on with
 * the outcome in the URL. Works without JavaScript: it is a plain form post.
 */
export async function retryEvent(form: FormData): Promise<void> {
  const back = safeReturnTo(form.get('return_to'), '/deliveries');
  const eventId = form.get('event_id');
  if (typeof eventId !== 'string') {
    redirect(back);
  }
  let result: [string, string];
  try {
    await retryWebhookEvent(eventId);
    result = ['retried', eventId];
  } catch (error) {
    if (error instanceof ApiCallError && (error.status === 404 || error.status === 409)) {
      result = ['retry_error', error.code];
    } else {
      throw error;
    }
  }
  redirect(withParam(back, ...result));
}
