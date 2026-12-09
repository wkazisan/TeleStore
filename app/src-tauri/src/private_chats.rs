//! Private (1:1) Telegram chats as read-only file sources.
//!
//! A private chat is listed alongside channel folders and opens to the
//! same file inventory: `cmd_get_files` already resolves any peer
//! (`resolve_peer` handles `Peer::User`) and `file_inventory` scans any
//! peer's messages, so browsing a DM reuses the channel paths unchanged.
//!
//! A DM is **not** a storage folder: writing into someone's 1:1
//! conversation (upload, rename, delete, move) is refused by
//! `forbid_private_chat_mutation` in `commands::utils`. Saved Messages
//! (no folder id, or the self peer) stays writable.
//!
//! The dialog classification below is deliberately client-free so the
//! `private_chats` native_e2e driver command can exercise it on fixture
//! dialogs without a live Telegram session.

use serde::{Deserialize, Serialize};

/// One 1:1 Telegram conversation, as shown in the sidebar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrivateChat {
    /// Telegram user id. Doubles as the `folder_id` for `cmd_get_files`.
    pub id: i64,
    /// Display name (`first_name` + `last_name`, or "Deleted Account").
    pub name: String,
    /// Public username, when the account has one.
    pub username: Option<String>,
    /// Bot accounts are listed too, flagged so the UI can tell them apart.
    pub is_bot: bool,
}

/// The user-peer facts a dialog contributes to classification.
#[derive(Debug, Clone)]
pub struct PrivateChatCandidate {
    pub id: i64,
    pub name: String,
    pub username: Option<String>,
    pub is_bot: bool,
    pub is_self: bool,
}

/// Classify dialogs into the private-chat list, keeping dialog
/// (most-recent-first) order. Channels and groups never reach this
/// function (only `Peer::User` dialogs are collected); the user's own
/// account is dropped here because Saved Messages already has its own
/// sidebar entry.
pub fn classify_private_chats(candidates: Vec<PrivateChatCandidate>) -> Vec<PrivateChat> {
    candidates
        .into_iter()
        .filter(|candidate| !candidate.is_self)
        .map(|candidate| PrivateChat {
            id: candidate.id,
            name: candidate.name,
            username: candidate.username,
            is_bot: candidate.is_bot,
        })
        .collect()
}

/// Pure core of the read-only guard: a mutation is blocked when the target
/// peer is a 1:1 user conversation with anyone other than the signed-in
/// account. Saved Messages (`folder_id` None) never reaches this check.
pub fn private_chat_mutation_blocked(is_user_peer: bool, peer_id: i64, self_id: i64) -> bool {
    is_user_peer && peer_id != self_id
}
