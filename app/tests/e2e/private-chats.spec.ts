import { expect, test } from '@playwright/test';
import { desktopFixture } from './desktop-fixture';

test('private chats list in the sidebar and open their files like a folder', async ({ page }) => {
  await desktopFixture(page);
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });

  // The section header and both fixture conversations render.
  const section = page.getByText('Private Chats', { exact: true });
  await expect(section).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Himu', { exact: true })).toBeVisible();
  await expect(page.getByText('Helper Bot', { exact: true })).toBeVisible();

  // Selecting a chat loads its files through the same file path as a
  // channel folder (folderId 101 = the Himu DM).
  await page.getByText('Himu', { exact: true }).click();
  await expect.poll(async () => {
    const calls = await page.evaluate(() => (window as any).__desktopTest.calls.filter(
      (call: any) => call.command === 'cmd_get_files' && call.args.folderId === 101,
    ));
    return calls.length;
  }).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Himu' })).toHaveAttribute('aria-current', 'page');
});
