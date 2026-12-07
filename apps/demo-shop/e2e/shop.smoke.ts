import { type Page, expect, test } from '@playwright/test';

/** Buys a product with the given Sandbox behaviour, from the shop's front page. */
async function buy(page: Page, product: RegExp, behavior: RegExp): Promise<void> {
  await page.goto('/');
  await page.getByRole('radio', { name: product }).check();
  await page.getByRole('radio', { name: behavior }).check();
  await page.getByRole('button', { name: 'Buy' }).click();
}

/** The rows of the order page's webhook table for one event type. */
const deliveriesOf = (page: Page, type: string) =>
  page.getByRole('row').filter({ has: page.getByText(type, { exact: true }) });

test('a provider that sends its webhook three times still makes one paid order, told once', async ({
  page,
}) => {
  await buy(page, /Jebena/, /sends its webhook three times/);

  await test.step('pay on the Sandbox checkout page, and go back to the shop', async () => {
    await expect(page).toHaveURL(/\/sandbox\/checkout\//);
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByText('Payment succeeded.')).toBeVisible();
    await page.getByRole('link', { name: 'Return to the shop' }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  });

  await test.step('the worker delivers the signed webhook, and the order becomes paid', async () => {
    await expect(page.getByTestId('order-status')).toHaveText('Paid', { timeout: 45_000 });
  });

  await test.step('Birr Rail absorbed the provider’s duplicates: one payment.succeeded', async () => {
    const succeeded = deliveriesOf(page, 'payment.succeeded');
    await expect(succeeded).toHaveCount(1);
    await expect(succeeded).toContainText('Applied: the payment is succeeded.');
  });
});

test('a declined payment fails the order at once, without a checkout page', async ({ page }) => {
  await buy(page, /Six sini cups/, /The provider declines/);

  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('order-status')).toHaveText('Payment failed');
  await expect(page.getByRole('button', { name: 'Pay now' })).toHaveCount(0);
});
