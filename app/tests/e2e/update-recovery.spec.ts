import { expect, test } from '@playwright/test';
import { desktopFixture, nativeCalls } from './desktop-fixture';

test('TeleStore never contacts an update server', async ({ page }) => {
  await page.clock.install();
  await desktopFixture(page);
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  // Past the old initial delay (5s) and a full recheck interval (6h): the
  // removed updater must never have been asked to check.
  await page.clock.fastForward(6 * 60 * 60 * 1_000 + 5 * 60 * 1_000);
  expect(await nativeCalls(page, 'plugin:updater|check')).toHaveLength(0);
  expect(await nativeCalls(page, 'plugin:updater|download')).toHaveLength(0);
  expect(await nativeCalls(page, 'plugin:updater|install')).toHaveLength(0);
  await expect(page.getByText('A new version', { exact: false })).toHaveCount(0);
});
