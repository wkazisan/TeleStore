import type { EncryptionState, FileEncryptionInfo } from './encryption';

export interface TelegramFile {
  id: number;
  name: string;
  size: number;
  sizeStr: string;
  created_at?: string;
  type?: 'folder' | 'file';
  folder_id?: number | null;
  encryption?: FileEncryptionInfo;
  encryption_state?: EncryptionState;
  mime_type?: string;
  file_ext?: string;
  is_favorite?: boolean;
  is_pinned?: boolean;
  /** A split file: one logical file stored as several Telegram documents. */
  is_split?: boolean;
  /** Number of parts, when `is_split` is true. */
  part_count?: number;
  last_opened_at?: number;
  offline_available?: boolean;
}

export type SmartView = 'recents' | 'favorites' | 'pinned' | 'offline' | 'large' | 'old' | 'duplicates';

export interface OfflineCacheStatus {
  file_count: number;
  total_bytes: number;
  max_files: number;
  max_bytes: number;
}

export interface StorageInsightResult {
  files: TelegramFile[];
  complete: boolean;
  scanned_count: number;
  duplicate_groups: number;
}

export interface TelegramFolder {
  id: number;
  name: string;
  parent_id?: number;
  username?: string;
  /** Whether the channel has a public username set. */
  is_public?: boolean;
  group_id?: number | null;
  display_order?: number;
}

/** One folder in the forum container's virtual tree (see `forum_topics.rs`). */
export interface TopicFolder {
  path: string;
  name: string;
  topic_id: number | null;
  missing: boolean;
}

/** One 1:1 Telegram conversation, listed as a read-only file source (see `private_chats.rs`). */
export interface PrivateChat {
  /** Telegram user id. Doubles as the `folder_id` for `cmd_get_files`. */
  id: number;
  name: string;
  username?: string | null;
  is_bot: boolean;
}

/** The topic folder the file list and uploads are currently scoped to. */
export interface ActiveTopic {
  /** Full virtual path, e.g. `Photos/2024`. */
  path: string;
  /** Telegram topic id; null until the folder's first file arrives (lazy). */
  topicId: number | null;
}

export interface FolderGroup {
  id: number;
  name: string;
  color_hex: string;
  display_order: number;
}

export interface FolderInviteInfo {
  link: string;
  is_public: boolean;
  username?: string;
}

export interface BandwidthStats {
  date: string;
  up_bytes: number;
  down_bytes: number;
  limit_bytes: number;
  period: 'weekly';
}
