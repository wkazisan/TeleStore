//! Forum topics: nested folders inside ONE forum supergroup container.
//!
//! Additive by design (locked spec §1.2): there is no `FolderBackend`
//! trait in this codebase, and a trait rewrite would touch every folder
//! call site. This module is the topic path alongside the existing
//! channel-folder path: a container is created once, each folder is one
//! topic (title = leaf name), and nesting is VIRTUAL — the full tree lives
//! in `.td-topics.json`, a JSON document message in the General topic
//! (id 1) of the container. A full `FolderBackend` trait refactor is a
//! follow-up; see the note at the bottom of this file.
//!
//! Rules enforced here:
//! * Broadcast channels CANNOT hold topics, so the container is a forum
//!   supergroup (`megagroup: true, forum: true`). Its about marker
//!   `[telegram-drive-forum]` is distinct from the folder marker, and its
//!   title carries no `[TD]` so the folder scan never lists it as a folder.
//! * LAZY topic creation: a folder's topic is created only when its first
//!   file arrives. Empty intermediate folders exist only in the index.
//! * A split file's parts AND its manifest go in the SAME topic (the
//!   `topic` threaded through `upload_split` / `upload_publication::send_to`).
//! * Rename/move = index update only (plus a topic title edit on rename).
//!   Delete = `messages.deleteTopicHistory` and ONLY with user confirmation.
//! * If a topic was deleted in the Telegram UI, its node is marked
//!   `missing` in the index; it is NEVER silently recreated.
//! * Fail loudly: a missing topic, a lost index, or a topic-rights error
//!   is an error with a clear message — never a silent fallback to channels.

use crate::commands::fs::split::read_small_document;
use crate::commands::utils::map_error;
use crate::models::FolderMetadata;
use crate::split_manifest::MAX_MANIFEST_BYTES;
use crate::workspace::store::Store;
use crate::workspace::AccountGuard;
use grammers_client::types::{Media, Peer};
use grammers_client::Client;
use grammers_session::types::PeerRef;
use grammers_tl_types as tl;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::RwLock;

/// Marker in the container channel's about text. Distinct from the
/// `[telegram-drive-folder]` folder marker.
pub const FORUM_CONTAINER_ABOUT_MARKER: &str = "[telegram-drive-forum]";
/// Title of the forum container. Deliberately no `[TD]`: the folder scan
/// matches titles containing `[td]`, and the container must never be
/// listed as a plain folder.
pub const FORUM_CONTAINER_TITLE: &str = "TeleStore Forum";
/// The tree-manifest document name, stored in the General topic.
pub const TOPICS_INDEX_DOCUMENT_NAME: &str = ".td-topics.json";
/// The General topic always exists and always has id 1.
pub const GENERAL_TOPIC_ID: i32 = 1;
const TOPICS_INDEX_FORMAT: &str = "td-topics/1";
/// Optimistic-concurrency attempts for an index write.
const INDEX_UPDATE_ATTEMPTS: usize = 3;
/// One page of General-topic history while looking for the index document.
const INDEX_SCAN_PAGE: i32 = 100;
/// Bounded scan of General-topic history for the index document.
const INDEX_SCAN_MAX_MESSAGES: i32 = 500;
const CONTAINER_CACHE_KIND: &str = "forum-container-v1";
const INDEX_MESSAGE_CACHE_KIND: &str = "forum-topics-index-v1";

/// One folder in the virtual tree. `topic_id` is `None` until the folder's
/// first file arrives (lazy creation). `missing` means the topic was
/// deleted in the Telegram UI; it is never silently recreated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TopicNode {
    pub id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub topic_id: Option<i32>,
    #[serde(default)]
    pub missing: bool,
}

/// The tree manifest. `version` increments on every write; writers use
/// read-before-write and retry on mismatch (multi-device).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TopicsIndex {
    pub format: String,
    pub version: u64,
    pub nodes: Vec<TopicNode>,
}

impl Default for TopicsIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl TopicsIndex {
    pub fn new() -> Self {
        Self {
            format: TOPICS_INDEX_FORMAT.to_string(),
            version: 0,
            nodes: Vec::new(),
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.format != TOPICS_INDEX_FORMAT {
            return Err(format!("Not a {TOPICS_INDEX_FORMAT} topics index"));
        }
        let mut seen = std::collections::HashSet::new();
        for node in &self.nodes {
            if node.id.is_empty() || node.name.is_empty() || node.name.contains(['/', '\\', '\0']) {
                return Err(format!("Topics index has an unsafe node {:?}", node.id));
            }
            if !seen.insert(node.id.clone()) {
                return Err(format!(
                    "Topics index has a duplicate node id {:?}",
                    node.id
                ));
            }
            if let Some(parent) = &node.parent_id {
                if !self.nodes.iter().any(|other| &other.id == parent) {
                    return Err(format!(
                        "Topics index node {:?} has an unknown parent {:?}",
                        node.id, parent
                    ));
                }
            }
        }
        Ok(())
    }

    pub fn to_json_bytes(&self) -> Result<Vec<u8>, String> {
        self.validate()?;
        serde_json::to_vec(self)
            .map_err(|error| format!("Could not serialize topics index: {error}"))
    }

    pub fn from_json_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() as u64 > MAX_MANIFEST_BYTES {
            return Err("Topics index document is implausibly large".into());
        }
        let index: Self = serde_json::from_slice(bytes)
            .map_err(|error| format!("Topics index is not valid JSON: {error}"))?;
        index.validate()?;
        Ok(index)
    }

    /// Full path of a node, e.g. `Photos/2024/Trips`. `None` for an
    /// unknown node id.
    pub fn node_path(&self, node_id: &str) -> Option<String> {
        let mut parts = Vec::new();
        let mut current = Some(node_id.to_string());
        while let Some(id) = current {
            let node = self.nodes.iter().find(|node| node.id == id)?;
            parts.push(node.name.clone());
            current = node.parent_id.clone();
        }
        parts.reverse();
        Some(parts.join("/"))
    }

    /// The node at `path` (`Photos/2024/Trips`), if it exists.
    pub fn find_by_path(&self, path: &str) -> Option<&TopicNode> {
        let segments = split_path(path);
        if segments.is_empty() {
            return None;
        }
        let mut parent: Option<String> = None;
        let mut found: Option<&TopicNode> = None;
        for segment in segments {
            found = self
                .nodes
                .iter()
                .find(|node| node.parent_id == parent && node.name == segment);
            parent = found.map(|node| node.id.clone());
            found?;
        }
        found
    }

    /// Ensure the whole chain for `path` exists, creating intermediate
    /// nodes (no topic yet) as needed. Returns the leaf node id.
    pub fn ensure_path(&mut self, path: &str) -> Result<String, String> {
        let segments = split_path(path);
        if segments.is_empty() {
            return Err("A folder path must not be empty".into());
        }
        let mut parent: Option<String> = None;
        let mut leaf_id = String::new();
        for segment in segments {
            let existing = self
                .nodes
                .iter()
                .find(|node| node.parent_id == parent && node.name == segment)
                .map(|node| node.id.clone());
            let id = match existing {
                Some(id) => id,
                None => {
                    let id = self.next_node_id();
                    self.nodes.push(TopicNode {
                        id: id.clone(),
                        parent_id: parent.clone(),
                        name: segment.to_string(),
                        topic_id: None,
                        missing: false,
                    });
                    id
                }
            };
            parent = Some(id.clone());
            leaf_id = id;
        }
        Ok(leaf_id)
    }

    fn next_node_id(&self) -> String {
        let mut max = 0u64;
        for node in &self.nodes {
            if let Some(number) = node
                .id
                .strip_prefix('n')
                .and_then(|rest| rest.parse::<u64>().ok())
            {
                max = max.max(number);
            }
        }
        format!("n{}", max + 1)
    }
}

fn split_path(path: &str) -> Vec<String> {
    path.split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
        .collect()
}

fn input_peer(peer: &Peer) -> tl::enums::InputPeer {
    PeerRef::from(peer).into()
}

async fn with_store<T: Send + 'static>(
    account: &AccountGuard,
    action: impl FnOnce(&Store) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let account = account.clone();
    tokio::task::spawn_blocking(move || {
        account.validate()?;
        let store = Store::open(&account.root, account.owner)?;
        let value = action(&store)?;
        account.validate()?;
        Ok(value)
    })
    .await
    .map_err(|error| error.to_string())?
}

// ---------------------------------------------------------------------------
// Per-message topic helpers (used by inventory / sync scans)
// ---------------------------------------------------------------------------

/// The topic a message belongs to: the `top_msg_id` of its reply header,
/// or its own id when it IS a topic's top (creation) message. `None` for
/// General-topic messages and Saved Messages.
pub fn topic_id_of_message(message: &grammers_client::types::Message) -> Option<i32> {
    // MessageReplyHeader::Header is a tuple variant around the struct.
    if let Some(tl::enums::MessageReplyHeader::Header(header)) = message.reply_header() {
        if let Some(top) = header.reply_to_top_id {
            return Some(top);
        }
    }
    if is_topic_create_message(message) {
        return Some(message.id());
    }
    None
}

/// True when the message belongs to `topic_id` (including the topic's own
/// top message). A file posted straight into the forum carries no reply
/// header — it lives in the General topic.
pub fn message_matches_topic(message: &grammers_client::types::Message, topic_id: i32) -> bool {
    match topic_id_of_message(message) {
        Some(top) => top == topic_id,
        None => topic_id == GENERAL_TOPIC_ID,
    }
}

/// True for the `messageActionTopicCreate` service message that opens a
/// topic. Inventory must skip these: they are not files.
pub fn is_topic_create_message(message: &grammers_client::types::Message) -> bool {
    matches!(
        message.action(),
        Some(tl::enums::MessageAction::TopicCreate(_))
    )
}

// ---------------------------------------------------------------------------
// The forum container (ONE private forum supergroup)
// ---------------------------------------------------------------------------

/// Find the forum container by its about marker, scanning dialogs for a
/// channel the user created whose full info carries
/// `[telegram-drive-forum]`. `None` when there is no container yet.
pub async fn find_forum_container(
    client: &Client,
    peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>,
) -> Result<Option<FolderMetadata>, String> {
    let mut dialogs = client.iter_dialogs();
    while let Some(dialog) = dialogs.next().await.map_err(|error| error.to_string())? {
        let Peer::Channel(channel) = &dialog.peer else {
            continue;
        };
        if !channel.raw.creator {
            continue;
        }
        let id = channel.raw.id;
        let access_hash = channel.raw.access_hash.unwrap_or(0);
        let name = channel.raw.title.clone();
        let username = channel.raw.username.clone();
        let input = tl::enums::InputChannel::Channel(tl::types::InputChannel {
            channel_id: id,
            access_hash,
        });
        match client
            .invoke(&tl::functions::channels::GetFullChannel { channel: input })
            .await
        {
            Ok(tl::enums::messages::ChatFull::Full(full)) => {
                // The generated ChatFull enum has an about() helper that
                // covers both the Full and the ChannelFull variants.
                let is_container = full
                    .full_chat
                    .about()
                    .contains(FORUM_CONTAINER_ABOUT_MARKER);
                if is_container {
                    peer_cache.write().await.insert(id, dialog.peer.clone());
                    return Ok(Some(FolderMetadata {
                        id,
                        name,
                        parent_id: None,
                        username,
                        is_public: false,
                        group_id: None,
                        display_order: 0,
                    }));
                }
            }
            Err(error) => {
                log::warn!("Could not read full info for channel {id}: {error}");
            }
        }
    }
    Ok(None)
}

/// Create the forum container. Mirrors `create_folder_inner`'s
/// invoke/extract pattern, but as a forum supergroup, NOT a broadcast
/// channel: broadcast channels cannot hold topics.
pub async fn create_forum_container(
    client: &Client,
    peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>,
) -> Result<FolderMetadata, String> {
    log::info!("Creating TeleStore forum container");
    let result = client
        .invoke(&tl::functions::channels::CreateChannel {
            broadcast: false,
            megagroup: true,
            forum: true,
            title: FORUM_CONTAINER_TITLE.to_string(),
            about: "TeleStore forum container for nested folders.\n[telegram-drive-forum]"
                .to_string(),
            geo_point: None,
            address: None,
            for_import: false,
            ttl_period: None,
        })
        .await
        .map_err(map_error)?;
    let (chat_id, access_hash) = match &result {
        tl::enums::Updates::Updates(updates) => {
            let chat = updates.chats.first().ok_or("No chat in updates")?;
            match chat {
                tl::enums::Chat::Channel(channel) => {
                    let channel_obj = grammers_client::types::Channel {
                        raw: channel.clone(),
                    };
                    peer_cache.write().await.insert(
                        channel.id,
                        grammers_client::types::Peer::Channel(channel_obj),
                    );
                    (channel.id, channel.access_hash.unwrap_or(0))
                }
                _ => return Err("Created chat is not a channel".to_string()),
            }
        }
        _ => return Err("Unexpected response (not Updates::Updates)".to_string()),
    };
    let _ = client
        .invoke(&tl::functions::messages::SetHistoryTtl {
            peer: tl::enums::InputPeer::Channel(tl::types::InputPeerChannel {
                channel_id: chat_id,
                access_hash,
            }),
            period: 0,
        })
        .await;
    let folder = FolderMetadata {
        id: chat_id,
        name: FORUM_CONTAINER_TITLE.to_string(),
        parent_id: None,
        username: None,
        is_public: false,
        group_id: None,
        display_order: 0,
    };
    Ok(folder)
}

async fn cached_container(account: &AccountGuard) -> Result<Option<FolderMetadata>, String> {
    with_store(account, move |store| {
        store.record::<FolderMetadata>(CONTAINER_CACHE_KIND, "container")
    })
    .await
}

async fn cache_container(account: &AccountGuard, folder: &FolderMetadata) -> Result<(), String> {
    let folder = folder.clone();
    with_store(account, move |store| {
        store.put_record(CONTAINER_CACHE_KIND, "container", &folder)
    })
    .await
}

/// The forum container, if one exists, without creating it. Checks the
/// locally cached id first: a container created moments ago may not show
/// up in the dialog scan yet, so a scan-only read would report "no
/// container" right after a successful create and the UI would look like
/// nothing happened. Falls back to the marker scan, caching what it finds.
pub async fn get_forum_container(
    client: &Client,
    peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>,
    account: &AccountGuard,
) -> Result<Option<FolderMetadata>, String> {
    if let Some(cached) = cached_container(account).await? {
        if crate::commands::utils::resolve_peer(client, Some(cached.id), peer_cache)
            .await
            .is_ok()
        {
            return Ok(Some(cached));
        }
        log::warn!(
            "Cached forum container {} no longer resolves; re-discovering it",
            cached.id
        );
    }
    if let Some(found) = find_forum_container(client, peer_cache).await? {
        cache_container(account, &found).await?;
        return Ok(Some(found));
    }
    Ok(None)
}

/// The forum container, creating it on first use. The chat id is cached
/// locally; a cached id that no longer resolves falls through to a marker
/// scan, then to creation. Existing `[TD]` broadcast channels are never
/// touched.
pub async fn ensure_forum_container(
    client: &Client,
    peer_cache: &Arc<RwLock<HashMap<i64, Peer>>>,
    account: &AccountGuard,
) -> Result<FolderMetadata, String> {
    if let Some(found) = get_forum_container(client, peer_cache, account).await? {
        return Ok(found);
    }
    let created = create_forum_container(client, peer_cache).await?;
    cache_container(account, &created).await?;
    Ok(created)
}

// ---------------------------------------------------------------------------
// Topic CRUD (raw `client.invoke`, like `create_folder_inner`)
// ---------------------------------------------------------------------------

fn fresh_random_id() -> i64 {
    // `messages.createForumTopic` REQUIRES a random_id. Fresh per topic;
    // zero is never a valid token.
    let id = rand::random::<i64>();
    if id == 0 {
        1
    } else {
        id
    }
}

/// The topic id created by a `createForumTopic` call: the id of the
/// `messageActionTopicCreate` service message it returns. `None` when the
/// response does not carry it — the caller must fail loudly, never guess
/// from titles (duplicate titles exist).
fn topic_id_from_updates(result: &tl::enums::Updates) -> Option<i32> {
    let tl::enums::Updates::Updates(updates) = result else {
        return None;
    };
    for update in &updates.updates {
        let message = match update {
            tl::enums::Update::NewChannelMessage(inner) => Some(&inner.message),
            tl::enums::Update::NewMessage(inner) => Some(&inner.message),
            _ => None,
        };
        let Some(message) = message else {
            continue;
        };
        // Only a service message carries an action; a plain message has none.
        let tl::enums::Message::Service(service) = message else {
            continue;
        };
        if matches!(service.action, tl::enums::MessageAction::TopicCreate(_)) {
            return Some(service.id);
        }
    }
    None
}

/// Create one topic (title = leaf name only) in the container. Returns the
/// new topic id. Fails clearly when the account lacks topic rights or the
/// forum is closed; it never falls back to a channel.
pub async fn create_topic(client: &Client, peer: &Peer, title: &str) -> Result<i32, String> {
    if title.trim().is_empty() {
        return Err("A topic title must not be empty".into());
    }
    let result = client
        .invoke(&tl::functions::messages::CreateForumTopic {
            title_missing: false,
            peer: input_peer(peer),
            title: title.to_string(),
            icon_color: None,
            icon_emoji_id: None,
            random_id: fresh_random_id(),
            send_as: None,
        })
        .await
        .map_err(|error| {
            let error = map_error(&error);
            if error.contains("TOPIC_CLOSED") || error.contains("CHAT_NOT_MODIFIED") {
                format!("Could not create the topic: the forum may be closed ({error})")
            } else if error.contains("CHAT_ADMIN_REQUIRED") || error.contains("RIGHTS") {
                format!(
                    "Could not create the topic: topic management rights are required ({error})"
                )
            } else {
                error
            }
        })?;
    topic_id_from_updates(&result).ok_or_else(|| {
        "[TOPIC_CREATE_UNCONFIRMED] Telegram did not return the new topic's id; the topic may exist but its id is unknown. Check the container before retrying.".to_string()
    })
}

/// Rename a topic (title edit) in place. The tree index must be updated
/// separately by the caller.
pub async fn rename_topic(
    client: &Client,
    peer: &Peer,
    topic_id: i32,
    new_title: &str,
) -> Result<(), String> {
    if new_title.trim().is_empty() {
        return Err("A topic title must not be empty".into());
    }
    client
        .invoke(&tl::functions::messages::EditForumTopic {
            peer: input_peer(peer),
            topic_id,
            title: Some(new_title.to_string()),
            icon_emoji_id: None,
            closed: None,
            hidden: None,
        })
        .await
        .map_err(map_error)?;
    Ok(())
}

/// Delete a topic AND EVERY MESSAGE IN IT. The caller must have explicit
/// user confirmation; this function does not ask.
pub async fn delete_topic_history(
    client: &Client,
    peer: &Peer,
    topic_id: i32,
) -> Result<(), String> {
    client
        .invoke(&tl::functions::messages::DeleteTopicHistory {
            peer: input_peer(peer),
            top_msg_id: topic_id,
        })
        .await
        .map_err(map_error)?;
    Ok(())
}

/// One topic as Telegram reports it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicInfo {
    pub id: i32,
    pub title: String,
    pub closed: bool,
}

fn topics_from_response(response: &tl::enums::messages::ForumTopics) -> Vec<TopicInfo> {
    let tl::enums::messages::ForumTopics::Topics(inner) = response;
    inner
        .topics
        .iter()
        .filter_map(|topic| match topic {
            tl::enums::ForumTopic::Topic(topic) => Some(TopicInfo {
                id: topic.id,
                title: topic.title.clone(),
                closed: topic.closed,
            }),
            // A deleted topic reports as `Deleted`; it is gone.
            tl::enums::ForumTopic::Deleted(_) => None,
        })
        .collect()
}

/// All topics in the container, newest first. Deleted topics are skipped.
pub async fn list_topics(client: &Client, peer: &Peer) -> Result<Vec<TopicInfo>, String> {
    let mut out = Vec::new();
    let mut offset_date = 0i32;
    let mut offset_id = 0i32;
    let mut offset_topic = 0i32;
    loop {
        let response = client
            .invoke(&tl::functions::messages::GetForumTopics {
                peer: input_peer(peer),
                q: None,
                offset_date,
                offset_id,
                offset_topic,
                limit: 100,
            })
            .await
            .map_err(map_error)?;
        let tl::enums::messages::ForumTopics::Topics(inner) = &response;
        let raw_topics = &inner.topics;
        let count = raw_topics.len();
        if count == 0 {
            break;
        }
        // Pagination resumes after the last topic seen (date + top message
        // + topic id together; a bare topic id does not page reliably).
        if let Some(tl::enums::ForumTopic::Topic(last)) = raw_topics.last() {
            offset_date = last.date;
            offset_id = last.top_message;
            offset_topic = last.id;
        }
        out.extend(topics_from_response(&response));
        if count < 100 {
            break;
        }
    }
    Ok(out)
}

/// The live topics in the container, by id, for reconciling the index
/// against Telegram (a topic deleted in the UI shows up as absent here).
pub async fn live_topic_ids(client: &Client, peer: &Peer) -> Result<Vec<i32>, String> {
    Ok(list_topics(client, peer)
        .await?
        .into_iter()
        .map(|topic| topic.id)
        .collect())
}

// ---------------------------------------------------------------------------
// `.td-topics.json` — the tree manifest in the General topic
// ---------------------------------------------------------------------------

async fn cached_index_message_id(
    account: &AccountGuard,
    container_id: i64,
) -> Result<Option<i32>, String> {
    let key = container_id.to_string();
    with_store(account, move |store| {
        store.record::<i32>(INDEX_MESSAGE_CACHE_KIND, &key)
    })
    .await
}

async fn cache_index_message_id(
    account: &AccountGuard,
    container_id: i64,
    message_id: i32,
) -> Result<(), String> {
    let key = container_id.to_string();
    with_store(account, move |store| {
        store.put_record(INDEX_MESSAGE_CACHE_KIND, &key, &message_id)
    })
    .await
}

fn messages_of(response: &tl::enums::messages::Messages) -> &[tl::enums::Message] {
    match response {
        tl::enums::messages::Messages::Messages(inner) => &inner.messages,
        tl::enums::messages::Messages::Slice(inner) => &inner.messages,
        tl::enums::messages::Messages::ChannelMessages(inner) => &inner.messages,
        tl::enums::messages::Messages::NotModified(_) => &[],
    }
}

/// Download and parse the index document carried by `message`, if that
/// message is the `.td-topics.json` document. `Ok(None)` for any other
/// message; `Err` for an unreadable index (fail loudly, never guess).
async fn index_from_message(
    client: &Client,
    message: &grammers_client::types::Message,
) -> Result<Option<TopicsIndex>, String> {
    let Some(Media::Document(document)) = message.media() else {
        return Ok(None);
    };
    if document.name() != TOPICS_INDEX_DOCUMENT_NAME {
        return Ok(None);
    }
    let media = message.media().ok_or("Topics index message has no media")?;
    let bytes = read_small_document(client, &media, MAX_MANIFEST_BYTES).await?;
    TopicsIndex::from_json_bytes(&bytes)
        .map(Some)
        .map_err(|error| format!("[TOPICS_INDEX_INVALID] {error}"))
}

/// Read the tree index and the message id carrying it. `Ok(None)` when no
/// index document exists yet (a fresh container). A cached message id is
/// tried first; a stale cache falls back to a bounded scan of the General
/// topic (id 1), where the index lives.
pub async fn read_topics_index(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
) -> Result<Option<(TopicsIndex, i32)>, String> {
    if let Some(cached) = cached_index_message_id(account, container_id).await? {
        let found = client
            .get_messages_by_id(peer, &[cached])
            .await
            .map_err(|error| error.to_string())?;
        if let Some(message) = found.into_iter().flatten().next() {
            if let Some(index) = index_from_message(client, &message).await? {
                return Ok(Some((index, cached)));
            }
            log::warn!("Cached topics index message {cached} is no longer the index; rescanning");
        }
    }
    // General-topic history: the index is a plain (unthreaded) message.
    let mut offset_id = 0i32;
    let mut scanned = 0i32;
    loop {
        let response = client
            .invoke(&tl::functions::messages::GetReplies {
                peer: input_peer(peer),
                msg_id: GENERAL_TOPIC_ID,
                offset_id,
                offset_date: 0,
                add_offset: 0,
                limit: INDEX_SCAN_PAGE,
                max_id: 0,
                min_id: 0,
                hash: 0,
            })
            .await
            .map_err(map_error)?;
        let messages = messages_of(&response);
        if messages.is_empty() {
            break;
        }
        for message in messages {
            scanned += 1;
            let tl::enums::Message::Message(raw) = message else {
                continue;
            };
            // Re-fetch as a client Message to reuse the media helpers.
            let found = client
                .get_messages_by_id(peer, &[raw.id])
                .await
                .map_err(|error| error.to_string())?;
            let Some(full) = found.into_iter().flatten().next() else {
                continue;
            };
            if let Some(index) = index_from_message(client, &full).await? {
                cache_index_message_id(account, container_id, raw.id).await?;
                return Ok(Some((index, raw.id)));
            }
        }
        offset_id = messages
            .last()
            .map(|message| match message {
                tl::enums::Message::Message(raw) => raw.id,
                _ => 0,
            })
            .unwrap_or(0);
        if messages.len() < INDEX_SCAN_PAGE as usize || scanned >= INDEX_SCAN_MAX_MESSAGES {
            break;
        }
    }
    Ok(None)
}

async fn upload_index_document(
    client: &Client,
    bytes: &[u8],
) -> Result<tl::types::InputMediaUploadedDocument, String> {
    let mut cursor = std::io::Cursor::new(bytes.to_vec());
    let uploaded = client
        .upload_stream(
            &mut cursor,
            bytes.len(),
            TOPICS_INDEX_DOCUMENT_NAME.to_string(),
        )
        .await
        .map_err(map_error)?;
    Ok(crate::upload_publication::document(uploaded, None))
}

/// Write `index` over the message `message_id` (same message, same id).
/// Falls back to delete + re-send when Telegram refuses the media edit;
/// the caller then learns the new id from the return value.
async fn edit_index_message(
    client: &Client,
    peer: &Peer,
    message_id: i32,
    index: &TopicsIndex,
) -> Result<i32, String> {
    let bytes = index.to_json_bytes()?;
    let media = upload_index_document(client, &bytes).await?;
    let edited = client
        .invoke(&tl::functions::messages::EditMessage {
            peer: input_peer(peer),
            id: message_id,
            no_webpage: false,
            invert_media: false,
            message: None,
            media: Some(tl::enums::InputMedia::UploadedDocument(media)),
            reply_markup: None,
            entities: None,
            schedule_date: None,
            quick_reply_shortcut_id: None,
            schedule_repeat_period: None,
        })
        .await;
    match edited {
        Ok(_) => Ok(message_id),
        Err(error) => {
            // Media edits on document messages are not verified live; if
            // Telegram refuses, delete + re-send instead. The id changes,
            // and the caller must cache the new one.
            log::warn!("Topics index media edit refused ({error}); re-sending the index");
            let _ = client
                .delete_messages(peer, &[message_id])
                .await
                .map_err(|error| error.to_string());
            send_index_message(client, peer, index).await
        }
    }
}

/// Send the index as a new document message in the General topic and
/// best-effort pin it there (a failed pin is ignored).
async fn send_index_message(
    client: &Client,
    peer: &Peer,
    index: &TopicsIndex,
) -> Result<i32, String> {
    let bytes = index.to_json_bytes()?;
    let media = upload_index_document(client, &bytes).await?;
    let id = crate::upload_publication::send(client, peer, media, String::new()).await?;
    let _ = client
        .invoke(&tl::functions::messages::UpdatePinnedMessage {
            silent: false,
            unpin: false,
            pm_oneside: false,
            peer: input_peer(peer),
            id,
        })
        .await;
    Ok(id)
}

/// Read the index, apply `update` to it, and write it back with
/// `version + 1`. Read-before-write with a retry when another device
/// changed the version in between. Returns the written index. Creates the
/// index on first use.
pub async fn update_topics_index<F>(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
    update: F,
) -> Result<TopicsIndex, String>
where
    F: Fn(&mut TopicsIndex) -> Result<(), String>,
{
    let mut last_error = String::new();
    for _ in 0..INDEX_UPDATE_ATTEMPTS {
        let (mut index, message_id) =
            match read_topics_index(client, peer, account, container_id).await? {
                Some((index, message_id)) => (index, Some(message_id)),
                None => (TopicsIndex::new(), None),
            };
        let base_version = index.version;
        update(&mut index)?;
        index.version = base_version + 1;
        index.validate()?;
        // Another device may have written since our read; re-read and
        // retry instead of overwriting its change.
        let fresh = read_topics_index(client, peer, account, container_id).await?;
        if let Some((fresh_index, _)) = &fresh {
            if fresh_index.version != base_version {
                last_error = format!(
                    "Topics index changed underneath this write (version {} -> {})",
                    base_version, fresh_index.version
                );
                continue;
            }
        } else if message_id.is_some() {
            last_error = "Topics index disappeared underneath this write".to_string();
            continue;
        }
        let written_id = match message_id {
            Some(id) => edit_index_message(client, peer, id, &index).await?,
            None => send_index_message(client, peer, &index).await?,
        };
        cache_index_message_id(account, container_id, written_id).await?;
        return Ok(index);
    }
    Err(format!(
        "[TOPICS_INDEX_CONFLICT] Could not write the topics index after {INDEX_UPDATE_ATTEMPTS} attempts: {last_error}"
    ))
}

// ---------------------------------------------------------------------------
// Lazy topic resolution + folder operations on the tree
// ---------------------------------------------------------------------------

/// The topic for `path`, creating it (and any missing intermediate index
/// nodes) on first use. A node marked `missing` is an error — a topic
/// deleted in the Telegram UI is never silently recreated.
pub async fn resolve_topic_for_path(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
    path: &str,
) -> Result<i32, String> {
    let segments = split_path(path);
    if segments.is_empty() {
        return Err("A folder path must not be empty".into());
    }
    if let Some((index, _)) = read_topics_index(client, peer, account, container_id).await? {
        if let Some(node) = index.find_by_path(path) {
            if node.missing {
                return Err(format!(
                    "[TOPIC_MISSING] The topic for '{path}' was deleted in Telegram; re-add the folder instead of recreating it silently"
                ));
            }
            if let Some(topic_id) = node.topic_id {
                return Ok(topic_id);
            }
        }
    }
    let leaf_name = segments.last().expect("non-empty path").clone();
    let created = create_topic(client, peer, &leaf_name).await?;
    let written = update_topics_index(client, peer, account, container_id, |index| {
        let leaf_id = index.ensure_path(path)?;
        let leaf = index
            .nodes
            .iter_mut()
            .find(|node| node.id == leaf_id)
            .ok_or("Topics index lost the folder just ensured")?;
        if leaf.missing {
            return Err(format!(
                "[TOPIC_MISSING] The topic for '{path}' was deleted in Telegram; re-add the folder instead of recreating it silently"
            ));
        }
        if leaf.topic_id.is_none() {
            leaf.topic_id = Some(created);
        }
        Ok(())
    })
    .await?;
    let node = written
        .find_by_path(path)
        .ok_or("Topics index lost the folder just written")?;
    match node.topic_id {
        Some(topic_id) => {
            if topic_id != created {
                log::warn!(
                    "Topic {created} for '{path}' was created but the index already had {topic_id}; the new topic is an unreferenced empty topic"
                );
            }
            Ok(topic_id)
        }
        None => {
            Err("[TOPIC_MISSING] The topics index has no topic for the folder just resolved".into())
        }
    }
}

/// Create a topic folder in the index ONLY. No Telegram topic is created
/// here: per the lazy-creation rule the folder's topic appears only when its
/// first file arrives (see `resolve_topic_for_path`, called at upload time).
/// Empty intermediate folders exist only in the index.
pub async fn create_topic_folder(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
    path: &str,
) -> Result<TopicFolderInfo, String> {
    if split_path(path).is_empty() {
        return Err("A folder path must not be empty".into());
    }
    let written = update_topics_index(client, peer, account, container_id, |index| {
        index.ensure_path(path)?;
        Ok(())
    })
    .await?;
    let node = written
        .find_by_path(path)
        .ok_or("Topics index lost the folder just ensured")?;
    Ok(TopicFolderInfo {
        path: written
            .node_path(&node.id)
            .unwrap_or_else(|| path.to_string()),
        name: node.name.clone(),
        topic_id: node.topic_id,
        missing: node.missing,
    })
}

/// Rename a folder: the topic title (when it exists) plus the index.
/// Move = index update only; call `update_topics_index` with a path change
/// (see `rename_topic_folder` for the title part).
pub async fn rename_topic_folder(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
    path: &str,
    new_leaf_name: &str,
) -> Result<(), String> {
    if new_leaf_name.trim().is_empty() || new_leaf_name.contains(['/', '\\', '\0']) {
        return Err("The new folder name is not a valid leaf name".into());
    }
    let current = read_topics_index(client, peer, account, container_id)
        .await?
        .map(|(index, _)| index);
    let Some(index) = current else {
        return Err(format!(
            "No topics index; the folder '{path}' does not exist"
        ));
    };
    let Some(node) = index.find_by_path(path) else {
        return Err(format!(
            "The folder '{path}' does not exist in the topics index"
        ));
    };
    if node.missing {
        return Err(format!(
            "[TOPIC_MISSING] The topic for '{path}' was deleted in Telegram"
        ));
    }
    if let Some(topic_id) = node.topic_id {
        rename_topic(client, peer, topic_id, new_leaf_name).await?;
    }
    let new_name = new_leaf_name.to_string();
    update_topics_index(client, peer, account, container_id, |index| {
        let leaf_id = index
            .find_by_path(path)
            .map(|node| node.id.clone())
            .ok_or_else(|| format!("The folder '{path}' disappeared from the topics index"))?;
        let leaf = index
            .nodes
            .iter_mut()
            .find(|node| node.id == leaf_id)
            .ok_or("Topics index lost the folder just found")?;
        leaf.name = new_name.clone();
        Ok(())
    })
    .await?;
    Ok(())
}

/// Delete a folder. `confirmed` MUST be true: deleting destroys every
/// message in the topic (`deleteTopicHistory`). A folder with subfolders
/// is refused — delete the leaves first. The node leaves the index.
pub async fn delete_topic_folder(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
    path: &str,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err(
            "[TOPIC_DELETE_NEEDS_CONFIRM] Deleting a topic folder destroys every message in the topic. Confirm explicitly to proceed.".into(),
        );
    }
    let current = read_topics_index(client, peer, account, container_id)
        .await?
        .map(|(index, _)| index);
    let Some(index) = current else {
        return Err(format!(
            "No topics index; the folder '{path}' does not exist"
        ));
    };
    let Some(node) = index.find_by_path(path) else {
        return Err(format!(
            "The folder '{path}' does not exist in the topics index"
        ));
    };
    if index
        .nodes
        .iter()
        .any(|other| other.parent_id.as_deref() == Some(node.id.as_str()))
    {
        return Err(format!(
            "The folder '{path}' still has subfolders; delete them first"
        ));
    }
    if let Some(topic_id) = node.topic_id {
        delete_topic_history(client, peer, topic_id).await?;
    }
    let node_id = node.id.clone();
    update_topics_index(client, peer, account, container_id, |index| {
        index.nodes.retain(|other| other.id != node_id);
        Ok(())
    })
    .await?;
    Ok(())
}

/// One folder as the frontend tree shows it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TopicFolderInfo {
    pub path: String,
    pub name: String,
    pub topic_id: Option<i32>,
    pub missing: bool,
}

/// The whole virtual tree, in index order. Empty when there is no index yet.
pub async fn list_topic_folders(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
) -> Result<Vec<TopicFolderInfo>, String> {
    let Some((index, _)) = read_topics_index(client, peer, account, container_id).await? else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for node in &index.nodes {
        let Some(path) = index.node_path(&node.id) else {
            continue;
        };
        out.push(TopicFolderInfo {
            path,
            name: node.name.clone(),
            topic_id: node.topic_id,
            missing: node.missing,
        });
    }
    Ok(out)
}

/// Mark the nodes whose topics no longer exist in Telegram as `missing`
/// (reconciliation after a UI-side delete). Returns the node ids marked.
pub async fn reconcile_missing_topics(
    client: &Client,
    peer: &Peer,
    account: &AccountGuard,
    container_id: i64,
) -> Result<Vec<String>, String> {
    let live = live_topic_ids(client, peer).await?;
    let current = read_topics_index(client, peer, account, container_id).await?;
    let Some((index, _)) = current else {
        return Ok(Vec::new());
    };
    let stale: Vec<String> = index
        .nodes
        .iter()
        .filter(|node| matches!(node.topic_id, Some(id) if !node.missing && !live.contains(&id)))
        .map(|node| node.id.clone())
        .collect();
    if stale.is_empty() {
        return Ok(Vec::new());
    }
    update_topics_index(client, peer, account, container_id, |index| {
        for node in index.nodes.iter_mut() {
            if stale.contains(&node.id) {
                node.missing = true;
            }
        }
        Ok(())
    })
    .await?;
    Ok(stale)
}

// ---------------------------------------------------------------------------
// Follow-up note (not this pass)
// ---------------------------------------------------------------------------
//
// A full `FolderBackend` trait (one interface with a channel backend and a
// topic backend, and every folder call site going through it) would make the
// two folder kinds interchangeable. It was deliberately NOT done here: the
// codebase has no backend abstraction today, and a trait rewrite would
// touch every folder call site for a first version. The topic path above
// is additive — new module + an optional topic target threaded through
// upload / download / inventory / sync — and the trait remains a
// follow-up once topic folders are proven live.
