import { expect, test } from '@playwright/test';
import { desktopFixture } from './desktop-fixture';

// TeleStore shows no sponsor surfaces at all: the one-time sponsor gateway,
// the desktop banner and the mobile Adsterra banner were removed for this
// fork. These journeys assert the app opens straight to the files and never
// renders a sponsor frame, iframe or offer, for any supporter state.

for (const supporterState of ['inactive', 'active', 'needs_refresh'] as const) {
  test(`a ${supporterState} account sees no sponsor surfaces`, async ({ page }) => {
    await page.clock.install();
    await desktopFixture(page, { supporterState });
    await page.goto('/');
    await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('complementary', { name: /Sponsored advertisement/ })).toHaveCount(0);
    await expect(page.locator('iframe[title="Sponsored"]')).toHaveCount(0);
    await expect(page.locator('iframe[src*="/ad-banner"]')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'A quick message from our sponsor' })).toHaveCount(0);
    // No sponsor surface returns after the old 15-minute interval either.
    await page.clock.fastForward(16 * 60_000);
    await expect(page.getByRole('complementary', { name: /Sponsored advertisement/ })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'A quick message from our sponsor' })).toHaveCount(0);
  });
}

test('the mobile dashboard shows no sponsor banner', async ({ page }) => {
  await desktopFixture(page, { platform: 'android', supporterState: 'inactive' });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('complementary', { name: /Sponsored advertisement/ })).toHaveCount(0);
  await expect(page.locator('iframe[src*="/ad-banner"]')).toHaveCount(0);
  await expect(page.getByText('Sponsored', { exact: true })).toHaveCount(0);
});
