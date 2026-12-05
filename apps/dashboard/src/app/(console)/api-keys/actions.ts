'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ApiCallError } from '@/lib/api';
import { createApiKey, revokeApiKey } from '@/lib/console-api';
import { hrefWith } from '@/lib/filters';

export interface CreateKeyState {
  /** The new key, shown once and kept only in the page's memory. */
  key: string | null;
  error: string | null;
}

export async function createKey(): Promise<CreateKeyState> {
  try {
    const created = await createApiKey();
    revalidatePath('/api-keys');
    return { key: created.key ?? null, error: null };
  } catch (error) {
    if (error instanceof ApiCallError && error.status === 409) {
      return { key: null, error: error.message };
    }
    throw error;
  }
}

/** Revokes a key, then shows the list again with the outcome. */
export async function revokeKey(form: FormData): Promise<void> {
  const keyId = form.get('key_id');
  if (typeof keyId !== 'string') {
    redirect('/api-keys');
  }
  let target: string;
  try {
    const revoked = await revokeApiKey(keyId);
    target = hrefWith('/api-keys', { revoked: revoked.prefix });
  } catch (error) {
    if (error instanceof ApiCallError && (error.status === 404 || error.status === 409)) {
      target = hrefWith('/api-keys', { error: error.code });
    } else {
      throw error;
    }
  }
  redirect(target);
}
