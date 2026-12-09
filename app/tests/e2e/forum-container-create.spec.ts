import { expect, test } from '@playwright/test';
import { desktopFixture, nativeCalls } from './desktop-fixture';

test('Create Group shows it is working and the forum container appears', async ({ page }) => {
  await desktopFixture(page, { holdForumContainer: true });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  // No container yet, so the Folders section offers to create the group.
  const createGroup = page.locator('button:has-text("Create Group")');
  await expect(createGroup).toBeVisible();
  await createGroup.click();
  // While the native create is still running, the button is busy
  // (disabled) instead of looking dead.
  await expect(createGroup).toBeDisabled();
  expect(await nativeCalls(page, 'cmd_ensure_forum_container')).toHaveLength(1);
  await page.evaluate(() => (window as any).__desktopTest.releaseForumContainer());
  // After the create resolves, the container is re-read and the
  // Create Group button is gone.
  await expect(createGroup).toHaveCount(0);
  expect(await nativeCalls(page, 'cmd_get_forum_container')).not.toHaveLength(0);
});
