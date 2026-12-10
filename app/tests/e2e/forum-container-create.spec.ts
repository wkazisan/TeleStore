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

// Once a forum container exists, the prominent Create Folder dialog offers
// a topic folder (the kind that appears under FOLDERS) and creating one
// calls cmd_create_topic_folder, instead of only ever making a channel.
test('Create Folder offers a topic folder once the container exists', async ({ page }) => {
  await desktopFixture(page, { holdForumContainer: true });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  const createGroup = page.locator('button:has-text("Create Group")');
  await createGroup.click();
  await page.evaluate(() => (window as any).__desktopTest.releaseForumContainer());
  await expect(createGroup).toHaveCount(0);

  // The sticky Create Folder button (visible text). The FOLDERS header "+" shares
  // the same accessible name but has no visible text, so has-text targets the
  // sticky button, not the inline topic input.
  await page.locator('button:has-text("Create Folder")').first().click();
  const create = page.getByRole('dialog', { name: 'Create Folder' });
  const topicKind = create.getByRole('radio', { name: 'Topic folder' });
  await expect(topicKind).toBeVisible();
  await expect(topicKind).toBeChecked();
  await expect(create.getByRole('radio', { name: 'Channel folder' })).toBeVisible();
  await create.getByRole('textbox').fill('Project files');
  await create.getByRole('button', { name: /create/i }).click();
  await expect(create).toHaveCount(0);
  expect(await nativeCalls(page, 'cmd_create_topic_folder')).toHaveLength(1);
  expect((await nativeCalls(page, 'cmd_create_topic_folder'))[0].args).toMatchObject({ path: 'Project files' });
  expect(await nativeCalls(page, 'cmd_create_folder')).toHaveLength(0);
});
