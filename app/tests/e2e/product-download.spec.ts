import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('TeleStore README download links point at the fork, never upstream', async () => {
  const readme = await readFile(new URL('../../../README.md', import.meta.url), 'utf8');
  expect(readme).toContain('[Download TeleStore for Windows](https://github.com/wkazisan/Telegram-Drive/releases/latest)');
  expect(readme).toContain('https://github.com/wkazisan/Telegram-Drive/releases/download/dev-4.2.1-telestore-1/TeleStore_4.2.1_x64-setup.exe');
  expect(readme).not.toContain('github.com/caamer20');
  expect(readme).not.toContain('telegram-drive.com');
  // The fork credits the original author in plain text (no upstream link).
  expect(readme).toContain('personal fork of Telegram-Drive by caamer20');
  expect(readme).toContain('no open-source licence');
  expect(readme).toContain('built with Muse AI');
});
