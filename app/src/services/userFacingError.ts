type Translate = (key: string, options?: Record<string, unknown>) => string;

const SAFE_ERROR_KEYS: Record<string, string> = {
  FOLDER_OFFLINE: 'workspace.error_network',
  VAULT_LOCKED: 'settings.vault_is_locked',
  ENCRYPTED_SHARE_UNAVAILABLE: 'common.operation_failed',
  ENCRYPTED_PREVIEW_UNAVAILABLE: 'archive.failed_read',
  WRONG_KEY_OR_CORRUPT: 'common.operation_failed',
};

function serializedError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

// Backend errors authored by us for the forum-container / topic-folder
// flow. They name the exact problem (no container yet, the forum group
// could not be created, a topic could not be created, a topic was deleted
// in Telegram) and contain no secrets or IDs beyond the user's own folder
// names — safe to show verbatim instead of the generic
// "operation could not be completed" toast. Anything not listed here still
// falls back to the generic message so raw Telegram/library errors never
// leak into the UI.
const USER_MEANINGFUL_PREFIXES = [
  'Could not create the TeleStore forum group',
  'There is no forum container yet',
  'A topic title must not be empty',
  'A folder path must not be empty',
  'Could not create the topic',
  'Telegram did not return the new topic',
  '[TOPIC_MISSING]',
];

/**
 * Converts backend failures into reviewed localized copy. Unknown error text is
 * deliberately discarded because it may contain paths, URLs, IDs, or secrets.
 */
export function userFacingError(error: unknown, t: Translate): string {
  const raw = serializedError(error);
  const code = raw.match(/^\[([A-Z0-9_]+)]/)?.[1];
  if (code && SAFE_ERROR_KEYS[code]) return t(SAFE_ERROR_KEYS[code]);

  const floodWait = raw.match(/FLOOD_WAIT_?(\d+)/i)?.[1];
  if (floodWait) {
    return t('auth.flood_wait_msg', { seconds: Number(floodWait) });
  }

  if (USER_MEANINGFUL_PREFIXES.some(prefix => raw.startsWith(prefix))) return raw;

  return t('common.operation_failed');
}

/** Native crypto errors retain both legacy CamelCase and wire-code spellings. */
export function recoveryError(error: unknown, t: Translate): string {
  const message = serializedError(error);
  const code = message.match(/^\[([a-z_]+)\]/i)?.[1].replace(/_/g, '').toLowerCase();
  switch (code) {
    case 'wrongkeyorcorrupt':
    case 'authfailed':
    case 'headerinvalid':
    case 'truncated':
    case 'kdflimitexceeded':
      return t('action_errors.verify_bundle');
    case 'vaultlocked':
      return t('settings.vault_is_locked');
    case 'ioerror':
      return t('activity.category_storage');
    case 'unsupportedversion':
      return t('settings.check_for_updates');
    default:
      return userFacingError(error, t);
  }
}
