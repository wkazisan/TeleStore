import { expect, test } from '@playwright/test';
import { desktopFixture, nativeCalls, openSettings } from './desktop-fixture';

// Regression for the build #9 report: a fresh account with no forum
// container typed a folder name in the FOLDERS inline create input and got
// only the generic "operation could not be completed" toast. Creating a
// topic folder now creates the forum group on first use, so the folder is
// created and appears under FOLDERS instead of failing.
test('Creating a topic folder works starting from no forum container', async ({ page }) => {
  await desktopFixture(page, { holdForumContainer: true });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  // No container yet, so the FOLDERS section offers to create the group.
  const createGroup = page.locator('button:has-text("Create Group")');
  await expect(createGroup).toBeVisible();
  await createGroup.click();
  await page.evaluate(() => (window as any).__desktopTest.releaseForumContainer());
  await expect(createGroup).toHaveCount(0);
  // No topic folders yet: the section offers the inline create input.
  await page.getByText('Folder is empty.', { exact: true }).click();
  const input = page.getByPlaceholder('Folder name');
  await expect(input).toBeVisible();
  await input.fill('Softwares');
  await input.press('Enter');
  await expect.poll(async () => (await nativeCalls(page, 'cmd_create_topic_folder')).length).toBe(1);
  expect((await nativeCalls(page, 'cmd_create_topic_folder'))[0].args).toMatchObject({ path: 'Softwares' });
  await expect(page.getByText('Softwares', { exact: true })).toBeVisible();
  await expect(page.getByText('The operation could not be completed', { exact: false })).toHaveCount(0);
});

// Regression for the build #9 report: Folder Sync could never target a
// topic, because its channel picker only offered [TD] channels. The sync
// form now offers the forum topics as a destination, so a mapping can carry
// a topic id and the sync engine resolves files into the topic.
test('A Folder Sync mapping can target a topic folder', async ({ page }) => {
  await desktopFixture(page, { holdForumContainer: true });
  await page.goto('/');
  await expect(page.getByText('Holiday folder photo.jpg', { exact: true })).toBeVisible({ timeout: 30_000 });
  await openSettings(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Folder Sync', exact: true }).click();

  // Pick the topic destination.
  await dialog.getByRole('button', { name: 'Topic folder', exact: true }).click();
  // No container yet: create the forum group from the sync form.
  const createGroup = dialog.getByRole('button', { name: 'Create Group', exact: true });
  await expect(createGroup).toBeVisible();
  await createGroup.click();
  await page.evaluate(() => (window as any).__desktopTest.releaseForumContainer());
  // No topic folders yet: create one inline in the sync form.
  const topicInput = dialog.getByPlaceholder('Folder name');
  await expect(topicInput).toBeVisible();
  await topicInput.fill('Softwares');
  await dialog.getByRole('button', { name: 'Create Folder', exact: true }).click();
  await expect.poll(async () => (await nativeCalls(page, 'cmd_create_topic_folder')).length).toBe(1);
  // The new topic folder is the selected destination.
  await dialog.getByRole('button', { name: 'Select a local folder' }).click();
  await dialog.getByRole('button', { name: 'Preview changes' }).click();
  await expect.poll(async () => (await nativeCalls(page, 'cmd_preview_sync_pair')).length).toBe(1);
  const preview = (await nativeCalls(page, 'cmd_preview_sync_pair'))[0].args.request;
  expect(preview.channelId).toBe(77);
  expect(preview.topicId).toBeGreaterThan(0);
  const save = dialog.getByRole('button', { name: 'Save paused mapping' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('Folder mapping saved')).toBeVisible();
  const saved = (await nativeCalls(page, 'cmd_add_sync_pair'))[0].args;
  expect(saved).toMatchObject({ localPath: '/synthetic/Library', channelId: 77, label: 'Softwares', isActive: false });
  expect(saved.topicId).toBeGreaterThan(0);
  // The saved mapping is labelled with its topic-folder path.
  await expect(dialog.getByText('Softwares', { exact: true })).toBeVisible();
});
