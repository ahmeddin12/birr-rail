import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { API_DIR, API_URL, apiEnv } from './smoke-env';

interface Seeded {
  api_key: string;
  failed_payment_id: string;
  failed_payment_reference: string;
  dead_event_id: string;
}

/** A fresh merchant with a declined payment whose webhook could not be delivered. */
function seed(): Seeded {
  const output = execFileSync(process.execPath, ['dist/cli/seed-console-demo.js'], {
    cwd: API_DIR,
    env: { ...process.env, ...apiEnv },
    encoding: 'utf8',
  });
  return JSON.parse(output.trim().split('\n').at(-1) ?? '') as Seeded;
}

test('someone who did not build Birr Rail finds a failed payment, sees why, and retries its webhook', async ({
  page,
  request,
}) => {
  const seeded = seed();

  await test.step('sign in with an API key', async () => {
    await page.goto('/login');
    await page.getByLabel('API key').fill(seeded.api_key);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/payments$/);
  });

  await test.step('find the failed payment by its reference', async () => {
    await page.getByLabel('Status').selectOption('failed');
    await page.getByLabel('Your reference (exact)').fill(seeded.failed_payment_reference);
    await page.getByRole('button', { name: 'Filter' }).click();
    const row = page.getByRole('row').filter({ hasText: seeded.failed_payment_reference });
    await expect(row).toHaveCount(1);
    await row.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/payments/${seeded.failed_payment_id}$`));
  });

  await test.step('read why it failed, in plain words, with the customer contact masked', async () => {
    await expect(page.getByRole('heading', { name: 'Why it is failed' })).toBeVisible();
    await expect(
      page
        .getByText('The provider refused the payment when it was created (code sandbox_declined).')
        .first(),
    ).toBeVisible();
    await expect(page.getByText('a***@example.com')).toBeVisible();
    await expect(page.getByText('abebe@example.com')).toHaveCount(0);
  });

  await test.step('retry the webhook that could not be delivered', async () => {
    await page.getByRole('link', { name: 'Failed deliveries' }).click();
    const row = page.getByRole('row').filter({ hasText: 'payment.failed' });
    await expect(row).toHaveCount(1);
    await row.getByRole('button', { name: 'Retry' }).click();
    await expect(
      page.getByText(`Event ${seeded.dead_event_id} is queued for delivery again.`),
    ).toBeVisible();
  });

  await test.step('the API agrees: the event is queued again with fresh attempts', async () => {
    const response = await request.get(`${API_URL}/v1/outbox/events/${seeded.dead_event_id}`, {
      headers: { Authorization: `Bearer ${seeded.api_key}` },
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'pending', attempts: 0 });
  });
});
