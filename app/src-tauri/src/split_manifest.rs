//! TDSPLIT1: files larger than one Telegram object, stored as ordered parts
//! plus one small JSON manifest message that is sent last.
//!
//! This module is pure: no Telegram, no Tauri, no filesystem state other than
//! the streaming hash helper. The transfer code lives in
//! `commands/fs/split.rs`; the listing and sync code only use the naming and
//! parsing helpers below.
//!
//! Locked layout (see the design brief, section 1.1):
//! * manifest document name: `<original-name>.td-split.json`
//! * part document name: `<upload_id>.tdpart.NNNN` (zero-padded, opaque)
//! * part caption: `TDPART:<upload_id>:<i>/<n>` (recovery if the manifest is lost)
//! * at most [`MAX_PARTS`] parts
//! * the manifest message id is the logical file id
//!
//! Encrypted (TDENC2) uploads are NOT split in this format version: `enc` is
//! always `"none"` and [`SplitManifest::validate`] rejects anything else.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};

pub const SPLIT_FORMAT: &str = "TDSPLIT1";
/// Manifest schema written by this build.
pub const SPLIT_VERSION: u32 = 1;
/// Oldest reader that can interpret a manifest written by this build.
pub const SPLIT_MIN_READER: u32 = 1;
pub const MANIFEST_SUFFIX: &str = ".td-split.json";
const PART_NAME_INFIX: &str = ".tdpart.";
pub const PART_CAPTION_PREFIX: &str = "TDPART:";
/// About 1.9 TB at the production part size. Larger files are refused.
pub const MAX_PARTS: usize = 1000;
/// A manifest is a few hundred bytes per part; anything near this is hostile
/// or corrupt, and is refused before it is parsed.
pub const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;

/// Telegram's per-object limit as enforced by this application.
pub const SPLIT_CAP_BYTES: u64 = 2_000_000_000;
/// Size of every part but the last. See the brief for why this is not 1 GB.
pub const SPLIT_PART_SIZE: u64 = 1_900_000_000;

#[cfg(feature = "native-e2e")]
fn e2e_override(name: &str) -> Option<u64> {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|value| *value > 0)
}

/// Files strictly larger than this are split. Production: [`SPLIT_CAP_BYTES`].
/// `TD_SPLIT_CAP_BYTES` overrides it ONLY in `native-e2e` builds.
pub fn split_threshold() -> u64 {
    #[cfg(feature = "native-e2e")]
    if let Some(value) = e2e_override("TD_SPLIT_CAP_BYTES") {
        return value;
    }
    SPLIT_CAP_BYTES
}

/// Size of each part but the last. Production: [`SPLIT_PART_SIZE`].
/// `TD_SPLIT_PART_SIZE` overrides it ONLY in `native-e2e` builds.
pub fn split_part_size() -> u64 {
    #[cfg(feature = "native-e2e")]
    if let Some(value) = e2e_override("TD_SPLIT_PART_SIZE") {
        return value;
    }
    SPLIT_PART_SIZE
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitPart {
    pub i: u32,
    /// Message id of the part in the same chat (and the same topic) as the manifest.
    pub msg: i32,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitManifest {
    pub format: String,
    pub v: u32,
    pub min_reader: u32,
    pub upload_id: String,
    pub name: String,
    pub mime: String,
    pub total_size: u64,
    pub part_size: u64,
    pub sha256: String,
    pub src_mtime: i64,
    pub enc: String,
    pub parts: Vec<SplitPart>,
}

/// Number of parts a file of `total` bytes needs, or an error when the file
/// is empty or would need more than [`MAX_PARTS`].
pub fn part_count(total: u64, part_size: u64) -> Result<usize, String> {
    if part_size == 0 {
        return Err("The split part size must be greater than zero".into());
    }
    if total == 0 {
        return Err("An empty file cannot be split".into());
    }
    let count = total.div_ceil(part_size);
    if count > MAX_PARTS as u64 {
        return Err(format!(
            "This file needs {count} parts; the limit is {MAX_PARTS} parts of {part_size} bytes"
        ));
    }
    Ok(count as usize)
}

/// Byte length of part `i` of a file of `total` bytes.
pub fn part_len(total: u64, part_size: u64, i: u32) -> u64 {
    let start = u64::from(i) * part_size;
    total.saturating_sub(start).min(part_size)
}

fn is_hex_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

impl SplitManifest {
    /// Fail loudly on anything this reader cannot trust or understand.
    pub fn validate(&self) -> Result<(), String> {
        if self.format != SPLIT_FORMAT {
            return Err(format!("Not a {SPLIT_FORMAT} manifest"));
        }
        if self.min_reader > SPLIT_VERSION {
            return Err(format!(
                "This split file needs a newer Telegram Drive (manifest requires reader {}, this build reads {})",
                self.min_reader, SPLIT_VERSION
            ));
        }
        if self.enc != "none" {
            return Err(format!(
                "Unsupported split encryption mode {:?}; this build only reads unencrypted split files",
                self.enc
            ));
        }
        if uuid::Uuid::parse_str(&self.upload_id).is_err() {
            return Err("Split manifest has an invalid upload_id".into());
        }
        if self.name.is_empty() || self.name.contains(['/', '\\', '\0']) {
            return Err("Split manifest has an unsafe file name".into());
        }
        if self.parts.is_empty() || self.parts.len() > MAX_PARTS {
            return Err(format!(
                "Split manifest lists {} parts; expected 1 to {MAX_PARTS}",
                self.parts.len()
            ));
        }
        if self.part_size == 0 || !is_hex_sha256(&self.sha256) {
            return Err("Split manifest has an invalid part size or whole-file hash".into());
        }
        let mut sum = 0u64;
        for (index, part) in self.parts.iter().enumerate() {
            if part.i as usize != index {
                return Err(format!("Split manifest part {index} is out of order"));
            }
            if part.msg <= 0 || part.size == 0 || part.size > self.part_size {
                return Err(format!("Split manifest part {index} is malformed"));
            }
            if index + 1 < self.parts.len() && part.size != self.part_size {
                return Err(format!(
                    "Split manifest part {index} is short but is not the last part"
                ));
            }
            if !is_hex_sha256(&part.sha256) {
                return Err(format!("Split manifest part {index} has an invalid hash"));
            }
            sum = sum
                .checked_add(part.size)
                .ok_or("Split manifest sizes overflow")?;
        }
        if sum != self.total_size || self.total_size == 0 {
            return Err(format!(
                "Split manifest parts add up to {sum} bytes but total_size is {}",
                self.total_size
            ));
        }
        Ok(())
    }

    pub fn to_json_bytes(&self) -> Result<Vec<u8>, String> {
        self.validate()?;
        serde_json::to_vec(self)
            .map_err(|error| format!("Could not serialize split manifest: {error}"))
    }

    /// Parse and validate. `bytes` is the whole manifest document.
    pub fn from_json_bytes(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() as u64 > MAX_MANIFEST_BYTES {
            return Err("Split manifest is implausibly large".into());
        }
        let manifest: Self = serde_json::from_slice(bytes)
            .map_err(|error| format!("Split manifest is not valid JSON: {error}"))?;
        manifest.validate()?;
        Ok(manifest)
    }

    /// Message ids of every part, in order.
    pub fn part_message_ids(&self) -> Vec<i32> {
        self.parts.iter().map(|part| part.msg).collect()
    }
}

/// `<original-name>.td-split.json`
pub fn manifest_document_name(original_name: &str) -> String {
    format!("{original_name}{MANIFEST_SUFFIX}")
}

pub fn is_split_manifest_name(document_name: &str) -> bool {
    document_name.len() > MANIFEST_SUFFIX.len() && document_name.ends_with(MANIFEST_SUFFIX)
}

/// `<upload_id>.tdpart.0000`
pub fn part_document_name(upload_id: &str, index: u32) -> String {
    format!("{upload_id}{PART_NAME_INFIX}{index:04}")
}

/// Index of a part from its document name, if the name is exactly
/// `<uuid>.tdpart.NNNN`.
pub fn split_part_index(document_name: &str) -> Option<u32> {
    let (id, digits) = document_name.split_once(PART_NAME_INFIX)?;
    if uuid::Uuid::parse_str(id).is_err()
        || digits.len() != 4
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    digits.parse().ok()
}

pub fn is_split_part_name(document_name: &str) -> bool {
    split_part_index(document_name).is_some()
}

/// `TDPART:<upload_id>:<i>/<n>`
pub fn part_caption(upload_id: &str, index: u32, count: usize) -> String {
    format!("{PART_CAPTION_PREFIX}{upload_id}:{index}/{count}")
}

/// Parse a part caption into `(upload_id, index, count)`.
pub fn parse_part_caption(caption: &str) -> Option<(String, u32, u32)> {
    let rest = caption.strip_prefix(PART_CAPTION_PREFIX)?;
    let (id, position) = rest.split_once(':')?;
    let (index, count) = position.split_once('/')?;
    uuid::Uuid::parse_str(id).ok()?;
    Some((id.to_owned(), index.parse().ok()?, count.parse().ok()?))
}

/// A listing treats a message as a part when either marker says so.
pub fn is_split_part(document_name: &str, caption: &str) -> bool {
    is_split_part_name(document_name) || parse_part_caption(caption).is_some()
}

/// `(upload_id, index)` for a part message, from its `TDPART:` caption
/// first, else from its `<uuid>.tdpart.NNNN` document name. `None` when
/// neither marker names a part. The fixture-driven sync path uses this; the
/// live scan reads the caption only, and records an unreadable part as
/// `("", 0)` instead.
pub fn parse_part_identity(document_name: &str, caption: &str) -> Option<(String, u32)> {
    if let Some((upload_id, index, _)) = parse_part_caption(caption) {
        return Some((upload_id, index));
    }
    let (id, _) = document_name.split_once(PART_NAME_INFIX)?;
    if uuid::Uuid::parse_str(id).is_err() {
        return None;
    }
    Some((id.to_owned(), split_part_index(document_name)?))
}

/// Stable message identity for one message of a split upload, derived from
/// the queue's id for the logical upload so a retry of the SAME part or
/// manifest reuses the SAME Telegram `random_id` (idempotent) while different
/// parts never collide. `purpose` is `"part"` or `"manifest"`.
pub fn derived_random_id(base: i64, upload_id: &str, purpose: &str, index: u32) -> i64 {
    let mut digest = Sha256::new();
    digest.update(b"td-split-random-id-v1\0");
    digest.update(base.to_le_bytes());
    digest.update(upload_id.as_bytes());
    digest.update([0]);
    digest.update(purpose.as_bytes());
    digest.update(index.to_le_bytes());
    let out = digest.finalize();
    let value = i64::from_le_bytes(out[..8].try_into().expect("8 bytes"));
    if value == 0 {
        1
    } else {
        value
    }
}

/// Remote fingerprint of a split file for Folder Sync. Built ONLY from the
/// manifest message id, the logical size and the whole-file SHA-256, so it is
/// stable across scans and does not change if part messages are re-sent.
pub fn manifest_fingerprint(manifest_message_id: i32, total_size: u64, sha256: &str) -> String {
    let mut digest = Sha256::new();
    digest.update(b"td-split-fingerprint-v1\0");
    digest.update(manifest_message_id.to_le_bytes());
    digest.update(total_size.to_le_bytes());
    digest.update(sha256.as_bytes());
    format!("split:{:x}", digest.finalize())
}

#[derive(Debug, Clone)]
pub struct PartDigest {
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct FileDigests {
    pub total_size: u64,
    pub sha256: String,
    pub parts: Vec<PartDigest>,
}

/// One streaming pass: the whole-file SHA-256 and each part's SHA-256.
/// Blocking; call it from `spawn_blocking`. `stop` is polled about once per
/// MiB and aborts the pass with `Err("Transfer cancelled")`.
pub fn hash_file_in_parts(
    path: &Path,
    part_size: u64,
    stop: impl Fn() -> bool,
) -> Result<FileDigests, String> {
    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut whole = Sha256::new();
    let mut part = Sha256::new();
    let mut in_part = 0u64;
    let mut total = 0u64;
    let mut parts = Vec::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        if stop() {
            return Err("Transfer cancelled".into());
        }
        let want = buffer.len().min((part_size - in_part) as usize);
        let read = file
            .read(&mut buffer[..want])
            .map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        whole.update(&buffer[..read]);
        part.update(&buffer[..read]);
        in_part += read as u64;
        total += read as u64;
        if in_part == part_size {
            parts.push(PartDigest {
                size: in_part,
                sha256: format!("{:x}", part.finalize_reset()),
            });
            in_part = 0;
        }
    }
    if in_part > 0 {
        parts.push(PartDigest {
            size: in_part,
            sha256: format!("{:x}", part.finalize()),
        });
    }
    Ok(FileDigests {
        total_size: total,
        sha256: format!("{:x}", whole.finalize()),
        parts,
    })
}
