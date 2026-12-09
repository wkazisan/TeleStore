import { test, expect } from '@playwright/test';
import { desktopFixture, nativeCalls, openSettings } from './desktop-fixture';

test('autostart toggle reflects the OS state and applies changes', async ({ page }) => {
  await desktopFixture(page, { autostartEnabled: false });
  await page.goto('/');
  await openSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  const toggle = dialog.getByRole('switch', { name: 'Start with Windows', exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  // Close-to-background stays wired next to it.
  await expect(dialog.getByRole('switch', { name: 'Keep running after the window closes', exact: true })).toBeVisible();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(await nativeCalls(page, 'plugin:autostart|enable')).toHaveLength(1);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(await nativeCalls(page, 'plugin:autostart|disable')).toHaveLength(1);
});

test('autostart toggle starts on when the OS state is enabled', async ({ page }) => {
  await desktopFixture(page, { autostartEnabled: true });
  await page.goto('/');
  await openSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const toggle = dialog.getByRole('switch', { name: 'Start with Windows', exact: true });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});
