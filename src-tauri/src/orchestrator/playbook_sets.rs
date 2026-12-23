//! Which playbook set the live file holds, and how one set's text is swapped for another's.
//!
//! The skill reads only the live file, so switching changes its content and stores the other set
//! beside it. No file records the choice: the set is always read from the live file itself.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use sha2::{Digest, Sha256};

use super::skill_playbooks::{
    numbered_free_path, read_bytes, read_playbooks, replace_file, reset_playbooks, write_playbooks,
    SkillPlaybooks, BUNDLED_PLAYBOOKS,
};

pub(super) const BUNDLED_LAB: &str = include_str!("../../assets/playbooks/lab.yaml");

// First line of the Lab's live file; a comment, because the skill refuses unknown YAML keys.
const LAB_MARKER: &str = "# alethe-set: lab";

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybookSet {
    Alethe,
    Lab,
    Custom,
}

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The hash on the marker line (empty when it has none) and the text after that line.
fn split_marker(text: &str) -> Option<(&str, &str)> {
    let (first, body) = text.split_once('\n').unwrap_or((text, ""));
    let rest = first.trim_end().strip_prefix(LAB_MARKER)?;
    (rest.is_empty() || rest.starts_with(' ')).then(|| (rest.trim_start(), body))
}

pub(super) fn unmarked(text: &str) -> &str {
    split_marker(text).map_or(text, |(_, body)| body)
}

fn digest(body: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(body.replace("\r\n", "\n").as_bytes())
    )
}

/// `None` is a missing live file; anything without the marker, readable or not, is the person's.
pub(super) fn set_of(live: Option<&[u8]>) -> PlaybookSet {
    let Some(bytes) = live else {
        return PlaybookSet::Alethe;
    };
    match std::str::from_utf8(bytes) {
        Ok(text) if split_marker(text).is_some() => PlaybookSet::Lab,
        _ => PlaybookSet::Custom,
    }
}

/// The hash of a Lab nobody edited since the app wrote it.
fn untouched_lab(bytes: &[u8]) -> Option<&str> {
    let (hash, body) = split_marker(std::str::from_utf8(bytes).ok()?)?;
    (hash == digest(body)).then_some(hash)
}

fn bundled_lab() -> String {
    let body = BUNDLED_LAB.replace("\r\n", "\n");
    format!("{LAB_MARKER} {}\n{body}", digest(&body))
}

/// Where a set that is not in use waits: `alethe-playbooks.lab.yaml` or `.custom.yaml`.
pub(super) fn stored_path(path: &Path, set: PlaybookSet) -> PathBuf {
    path.with_extension(format!("{}.yaml", stored_name(set)))
}

fn stored_name(set: PlaybookSet) -> &'static str {
    match set {
        PlaybookSet::Alethe => "alethe",
        PlaybookSet::Lab => "lab",
        PlaybookSet::Custom => "custom",
    }
}

/// Stores the live bytes as `set`, unchecked: a file that no longer parses may still be fixable.
/// Returns where a different older copy was moved to.
fn keep(path: &Path, set: PlaybookSet, bytes: &[u8]) -> Result<Option<String>, String> {
    let stored = stored_path(path, set);
    let mut kept = None;
    if read_bytes(&stored)?.is_some_and(|older| older != bytes) {
        let aside = numbered_free_path(path, stored_name(set), "yaml");
        std::fs::rename(&stored, &aside).map_err(|error| format!("backup_failed:{error}"))?;
        kept = Some(aside.display().to_string());
    }
    replace_file(&stored, bytes)?;
    Ok(kept)
}

// An untouched Lab follows the one that ships with the app.
fn load_locked(path: &Path) -> Result<SkillPlaybooks, String> {
    let outdated = read_bytes(path)?
        .is_some_and(|bytes| untouched_lab(&bytes).is_some_and(|hash| hash != digest(BUNDLED_LAB)));
    if outdated {
        return write_playbooks(path, &bundled_lab());
    }
    read_playbooks(path)
}

pub(super) fn load(path: &Path) -> Result<SkillPlaybooks, String> {
    let _guard = lock();
    load_locked(path)
}

pub(super) fn select(path: &Path, target: PlaybookSet) -> Result<SkillPlaybooks, String> {
    let _guard = lock();
    let live = read_bytes(path)?;
    let current = set_of(live.as_deref());
    if target == current {
        return load_locked(path);
    }
    let stored = stored_path(path, target);
    if target == PlaybookSet::Custom && !stored.is_file() {
        return Err("playbook_set_missing".to_string());
    }
    let mut kept = None;
    if let Some(bytes) = live.filter(|bytes| untouched_lab(bytes).is_none()) {
        kept = keep(path, current, &bytes)?;
    }
    // One operation puts the target in place, so a crash leaves one set or the other in use.
    match target {
        PlaybookSet::Alethe => {
            std::fs::remove_file(path).map_err(|error| format!("write_failed:{error}"))?;
        }
        PlaybookSet::Lab if !stored.is_file() => {
            write_playbooks(path, &bundled_lab())?;
        }
        _ => std::fs::rename(&stored, path).map_err(|error| format!("write_failed:{error}"))?,
    }
    let mut read = load_locked(path)?;
    read.kept = kept;
    Ok(read)
}

/// Identifies the live bytes the screen loaded; empty without a file.
pub(super) fn version_of(live: Option<&[u8]>) -> String {
    live.map(|bytes| format!("{:x}", Sha256::digest(bytes)))
        .unwrap_or_default()
}

// The screen's text may only replace the file it was loaded from, not one changed since.
fn expect_version(path: &Path, version: &str) -> Result<PlaybookSet, String> {
    let live = read_bytes(path)?;
    if version_of(live.as_deref()) != version {
        return Err("playbook_set_changed".to_string());
    }
    Ok(set_of(live.as_deref()))
}

pub(super) fn save(path: &Path, text: &str, version: &str) -> Result<SkillPlaybooks, String> {
    let _guard = lock();
    let set = expect_version(path, version)?;
    // The only place a saved file gains or loses the marker.
    let body = unmarked(text);
    match set {
        PlaybookSet::Alethe if stored_path(path, PlaybookSet::Custom).exists() => {
            Err("playbook_copy_exists".to_string())
        }
        PlaybookSet::Lab if body.trim().is_empty() => Err("invalid_playbooks".to_string()),
        // No hash: a saved Lab is the person's and stops following the bundled one.
        PlaybookSet::Lab => write_playbooks(path, &format!("{LAB_MARKER}\n{body}")),
        _ => write_playbooks(path, body),
    }
}

pub(super) fn restore(path: &Path, version: &str) -> Result<SkillPlaybooks, String> {
    let _guard = lock();
    match expect_version(path, version)? {
        PlaybookSet::Lab => reset_playbooks(path, &bundled_lab()),
        _ => reset_playbooks(path, BUNDLED_PLAYBOOKS),
    }
}
