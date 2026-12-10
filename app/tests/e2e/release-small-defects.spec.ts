import { expect, test } from '@playwright/test';
import { desktopFixture, nativeCalls, openSettings } from './desktop-fixture';

test('donation entry points are absent after donations were removed', async ({ page }) => {
  await desktopFixture(page, { signedOut: true });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Donate', exact: true })).toHaveCount(0);
});

test('supporter terms and fixture PayPal approval still reach the URL opener', async ({ page }) => {
  await desktopFixture(page, { supporterState: 'inactive' });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible();
  await openSettings(page);
  await page.getByRole('button', { name: /Lifetime (?:License|license purchased)/ }).click();
  const section = page.locator('#desktop-supporter-section');
  await section.getByRole('button', { name: 'Read full terms', exact: true }).click();
  await expect.poll(async () => (await nativeCalls(page, 'plugin:shell|open')).some(call => call.args.path === 'https://example.invalid/terms')).toBe(true);
  await page.evaluate(() => { (window as any).__desktopTest.allowCheckoutFixture = true; });
  await section.getByRole('checkbox').check();
  await section.getByRole('button', { name: 'Get lifetime ad-free · $5', exact: true }).click();
  await expect.poll(async () => (await nativeCalls(page, 'plugin:shell|open')).some(call => call.args.path === 'https://www.sandbox.paypal.com/checkoutnow?token=PUBLIC-FIXTURE')).toBe(true);
});


test('storage insights show when their retained inventory is partial', async ({ page }) => {
  await desktopFixture(page);
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Large files', exact: true }).click();
  await expect(page.getByText('1200 indexed results · partial inventory', { exact: true })).toBeVisible();
});
