'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ApiCallError } from '@/lib/api';
import { saveWebhookEndpoint, sendTestEvent } from '@/lib/console-api';
import { hrefWith } from '@/lib/filters';

export interface EndpointState {
  saved: boolean;
  /** A new signing secret, shown once: on the first save, or when rotated. */
  secret: string | null;
  error: string | null;
}

export async function saveEndpoint(
  _previous: EndpointState,
  form: FormData,
): Promise<EndpointState> {
  const url = form.get('url');
  if (typeof url !== 'string' || url.trim() === '') {
    return { saved: false, secret: null, error: 'Enter the URL of your webhook endpoint.' };
  }
  try {
    const endpoint = await saveWebhookEndpoint(url.trim(), form.get('rotate_secret') === 'on');
    revalidatePath('/settings');
    return { saved: true, secret: endpoint.secret ?? null, error: null };
  } catch (error) {
    if (error instanceof ApiCallError && error.status === 400) {
      const reason = error.details?.reason;
      return {
        saved: false,
        secret: null,
        error:
          error.code === 'webhook_url_rejected'
            ? `Birr Rail will not send webhooks to this URL${typeof reason === 'string' ? `: ${reason}` : ''}.`
            : 'Enter a full https:// URL.',
      };
    }
    throw error;
  }
}

/** Queues a webhook.test event, then shows how its delivery goes. */
export async function sendTest(): Promise<void> {
  let target: string;
  try {
    const event = await sendTestEvent();
    target = hrefWith('/settings', { test: event.id });
  } catch (error) {
    if (error instanceof ApiCallError && error.status === 404) {
      target = hrefWith('/settings', { test_error: 'no_endpoint' });
    } else {
      throw error;
    }
  }
  redirect(target);
}
