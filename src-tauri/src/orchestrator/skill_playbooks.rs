use std::path::{Path, PathBuf};

use super::playbook_sets::{self, set_of, stored_path, unmarked, version_of, PlaybookSet};
use super::skill_policy::{expand_home, skill_policy_path};

// `user_playbooks_path` in the skill's orchestrate.py reads the same name and variable.
const SKILL_PLAYBOOKS_FILE: &str = "alethe-playbooks.yaml";
const SKILL_PLAYBOOKS_ENV: &str = "ALETHE_ORCHESTRATE_PLAYBOOKS";
pub(super) const BUNDLED_PLAYBOOKS: &str =
    include_str!("../../assets/skills/alethe/playbooks.yaml");
const MAX_PLAYBOOKS_BYTES: usize = 1 << 20;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPlaybooks {
    /// `None` when the file exists and is not text. A Lab comes without its identity line: the app
    /// owns that line and writes it again on save.
    pub(super) text: Option<String>,
    path: String,
    pub(super) custom: bool,
    pub(super) set: PlaybookSet,
    /// Sent back on save and restore, so an edit made outside the app is not overwritten.
    pub(super) version: String,
    pub(super) has_copy: bool,
    /// Where a switch moved an older stored copy that differed from the one it stored.
    pub(super) kept: Option<String>,
}

pub(super) fn skill_playbooks_path() -> Result<PathBuf, String> {
    if let Some(configured) =
        std::env::var_os(SKILL_PLAYBOOKS_ENV).filter(|value| !value.is_empty())
    {
        return Ok(expand_home(configured));
    }
    Ok(skill_policy_path()?.with_file_name(SKILL_PLAYBOOKS_FILE))
}

pub(super) fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("read_failed:{error}")),
    }
}

pub(super) fn read_playbooks(path: &Path) -> Result<SkillPlaybooks, String> {
    Ok(describe(path, read_bytes(path)?))
}

fn describe(path: &Path, bytes: Option<Vec<u8>>) -> SkillPlaybooks {
    let set = set_of(bytes.as_deref());
    let custom = bytes.is_some();
    let version = version_of(bytes.as_deref());
    let text = match bytes {
        None => Some(BUNDLED_PLAYBOOKS.to_string()),
        Some(bytes) => String::from_utf8(bytes).ok().map(|text| match set {
            PlaybookSet::Lab => unmarked(&text).to_string(),
            _ => text,
        }),
    };
    SkillPlaybooks {
        text,
        path: path.display().to_string(),
        custom,
        set,
        version,
        has_copy: set == PlaybookSet::Custom || stored_path(path, PlaybookSet::Custom).exists(),
        kept: None,
    }
}

// Staged and renamed, so a crash leaves the old file or the new one, never half of either.
pub(super) fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "orchestrator_playbooks_parent_missing".to_string())?;
    std::fs::create_dir_all(parent).map_err(|error| format!("mkdir_failed:{error}"))?;
    let staging = path.with_extension("yaml.tmp");
    std::fs::write(&staging, bytes).map_err(|error| format!("write_failed:{error}"))?;
    if let Err(error) = std::fs::rename(&staging, path) {
        let _ = std::fs::remove_file(&staging);
        return Err(format!("write_failed:{error}"));
    }
    Ok(())
}

pub(super) fn write_playbooks(path: &Path, text: &str) -> Result<SkillPlaybooks, String> {
    if text.trim().is_empty() || text.len() > MAX_PLAYBOOKS_BYTES {
        return Err("invalid_playbooks".to_string());
    }
    replace_file(path, text.as_bytes())?;
    // Not read back: a file changed right after the write would lend its version to this text.
    Ok(describe(path, Some(text.as_bytes().to_vec())))
}

/// The first `<before>.<n>.<after>` beside `path` that no file has taken.
pub(super) fn numbered_free_path(path: &Path, before: &str, after: &str) -> PathBuf {
    let mut number = 1;
    loop {
        let candidate = path.with_extension(format!("{before}.{number}.{after}"));
        if !candidate.exists() {
            return candidate;
        }
        number += 1;
    }
}

// The person's copy is moved aside, never deleted: a file that no longer parses may still be fixable.
pub(super) fn reset_playbooks(path: &Path, bundled: &str) -> Result<SkillPlaybooks, String> {
    if path.exists() {
        let backup = path.with_extension("yaml.bak");
        if backup.exists() {
            std::fs::rename(&backup, numbered_free_path(path, "yaml", "bak"))
                .map_err(|error| format!("backup_failed:{error}"))?;
        }
        std::fs::rename(path, backup).map_err(|error| format!("backup_failed:{error}"))?;
    }
    write_playbooks(path, bundled)
}

#[tauri::command]
pub fn orchestrator_reset_playbooks(version: String) -> Result<SkillPlaybooks, String> {
    playbook_sets::restore(&skill_playbooks_path()?, &version)
}

/// The playbooks the skill plans with: the set in the live file, or the bundled file without one.
/// `select` switches to another set first.
#[tauri::command(async)]
pub fn orchestrator_playbooks(select: Option<PlaybookSet>) -> Result<SkillPlaybooks, String> {
    let path = skill_playbooks_path()?;
    match select {
        Some(set) => playbook_sets::select(&path, set),
        None => playbook_sets::load(&path),
    }
}

#[tauri::command]
pub fn orchestrator_save_playbooks(
    text: String,
    version: String,
) -> Result<SkillPlaybooks, String> {
    playbook_sets::save(&skill_playbooks_path()?, &text, &version)
}
