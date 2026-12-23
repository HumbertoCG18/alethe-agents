use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::playbook_sets::{load, restore, save, select, PlaybookSet, BUNDLED_LAB};
use super::skill_playbooks::{skill_playbooks_path, BUNDLED_PLAYBOOKS};
use super::skill_policy::{expand_home, skill_policy_path, HOME_ENV};
use crate::orchestrator_core::{Core, OrchestrationSettings};
use crate::process::child_env::command;

use PlaybookSet::{Alethe, Custom, Lab};

const MARKER: &str = "# alethe-set: lab";
const MINE: &str = "# mine\r\nversion: 1\r\nplaybooks: {}\r\n";

struct Folder(PathBuf);

impl Folder {
    fn new() -> Self {
        let folder = std::env::temp_dir().join(format!("alethe-sets-{}", nanoid::nanoid!(8)));
        std::fs::create_dir_all(&folder).expect("folder");
        Self(folder)
    }

    fn live(&self) -> PathBuf {
        self.file("alethe-playbooks.yaml")
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn put(&self, name: &str, bytes: impl AsRef<[u8]>) {
        std::fs::write(self.file(name), bytes).expect("put");
    }

    fn get(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.file(name)).ok()
    }

    /// Whether some file in the folder still holds exactly this text.
    fn holds(&self, text: &str) -> bool {
        std::fs::read_dir(&self.0)
            .expect("folder")
            .flatten()
            .any(|entry| std::fs::read(entry.path()).is_ok_and(|bytes| bytes == text.as_bytes()))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

/// The live file as the app writes a Lab nobody edited.
fn untouched_lab() -> String {
    let folder = Folder::new();
    select(&folder.live(), Lab).expect("lab");
    folder.get("alethe-playbooks.yaml").expect("live")
}

fn marked_with(body: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{MARKER} {:x}\n{body}", Sha256::digest(lf(body).as_bytes()))
}

fn set_of(path: &Path) -> PlaybookSet {
    load(path).expect("load").set
}

fn version(path: &Path) -> String {
    load(path).expect("load").version
}

#[test]
fn the_set_in_use_comes_from_the_live_file_alone() {
    let folder = Folder::new();
    let live = folder.live();
    let absent = load(&live).expect("absent");
    assert_eq!(absent.set, Alethe);
    assert_eq!(absent.text.as_deref(), Some(BUNDLED_PLAYBOOKS));
    assert!(!absent.custom && !absent.has_copy);
    assert!(!live.exists());

    folder.put("alethe-playbooks.yaml", MINE);
    let plain = load(&live).expect("plain");
    assert_eq!(plain.set, Custom);
    assert_eq!(plain.text.as_deref(), Some(MINE));
    assert!(plain.custom && plain.has_copy);

    let written = untouched_lab();
    assert!(written.starts_with(&format!("{MARKER} ")));
    assert_eq!(written, marked_with(&lf(BUNDLED_LAB)));
    for text in [
        written.clone(),
        written.replace('\n', "\r\n"),
        format!("{MARKER} 0000\nversion: 1\n"),
        format!("{MARKER}\nversion: 1\n"),
    ] {
        folder.put("alethe-playbooks.yaml", &text);
        let read = load(&live).expect("lab");
        assert_eq!(read.set, Lab);
        assert!(!read.text.expect("text").contains(MARKER));
        assert_eq!(folder.get("alethe-playbooks.yaml"), Some(text));
    }

    folder.put("alethe-playbooks.yaml", "# alethe-set: other\n");
    assert_eq!(set_of(&live), Custom);
}

#[test]
fn switching_around_gives_each_set_its_own_text_back() {
    let folder = Folder::new();
    let live = folder.live();
    folder.put("alethe-playbooks.yaml", MINE);

    let lab = select(&live, Lab).expect("lab");
    assert_eq!(lab.set, Lab);
    assert_eq!(lab.text, Some(lf(BUNDLED_LAB)));
    assert!(lab.has_copy && lab.kept.is_none());

    let edited = "version: 1\nplaybooks: { edited: {} }\n";
    let saved = save(&live, &format!("{MARKER} abc\n{edited}"), &version(&live)).expect("save");
    assert_eq!(saved.set, Lab);
    assert_eq!(saved.text.as_deref(), Some(edited));
    assert_eq!(
        folder.get("alethe-playbooks.yaml"),
        Some(format!("{MARKER}\n{edited}"))
    );

    let alethe = select(&live, Alethe).expect("alethe");
    assert_eq!(alethe.set, Alethe);
    assert!(alethe.has_copy && !live.exists());

    let custom = select(&live, Custom).expect("custom");
    assert_eq!(custom.set, Custom);
    assert_eq!(custom.text.as_deref(), Some(MINE));
    assert!(!folder.file("alethe-playbooks.custom.yaml").exists());

    let reopened = select(&live, Lab).expect("lab again");
    assert_eq!(reopened.text.as_deref(), Some(edited));
    assert_eq!(
        folder.get("alethe-playbooks.yaml"),
        Some(format!("{MARKER}\n{edited}"))
    );
    assert!(!folder.file("alethe-playbooks.lab.yaml").exists());
}

#[test]
fn an_untouched_lab_is_not_stored() {
    let folder = Folder::new();
    select(&folder.live(), Lab).expect("lab");
    select(&folder.live(), Alethe).expect("alethe");
    assert!(!folder.file("alethe-playbooks.lab.yaml").exists());
}

// The switch writes a staging file, may move an older stored copy aside, renames the staging file
// over the stored one and only then changes the live file. Each case is the disk after one of them.
#[test]
fn a_crash_at_any_point_of_a_switch_loses_nothing() {
    const OLD: &str = "version: 1\nplaybooks: { old: {} }\n";
    let lab = untouched_lab();
    let cases: &[(&[(&str, &str)], PlaybookSet)] = &[
        (&[("alethe-playbooks.yaml", MINE)], Custom),
        (
            &[
                ("alethe-playbooks.yaml", MINE),
                ("alethe-playbooks.custom.yaml.tmp", "version"),
            ],
            Custom,
        ),
        (
            &[
                ("alethe-playbooks.yaml", MINE),
                ("alethe-playbooks.custom.1.yaml", OLD),
                ("alethe-playbooks.custom.yaml.tmp", MINE),
            ],
            Custom,
        ),
        (
            &[
                ("alethe-playbooks.yaml", MINE),
                ("alethe-playbooks.custom.yaml", MINE),
                ("alethe-playbooks.yaml.tmp", "half a lab"),
            ],
            Custom,
        ),
        (
            &[
                ("alethe-playbooks.yaml", &lab),
                ("alethe-playbooks.custom.yaml", MINE),
            ],
            Lab,
        ),
        (&[("alethe-playbooks.custom.yaml", MINE)], Alethe),
    ];
    for (files, expected) in cases {
        let folder = Folder::new();
        for (name, text) in *files {
            folder.put(name, text);
        }
        assert_eq!(set_of(&folder.live()), *expected);
        let other = if *expected == Alethe { Lab } else { Alethe };
        assert_eq!(select(&folder.live(), other).expect("other").set, other);
        let back = select(&folder.live(), Custom).expect("back");
        assert_eq!(back.text.as_deref(), Some(MINE));
        assert!(back.kept.is_none());
        if files.iter().any(|(_, text)| *text == OLD) {
            assert!(folder.holds(OLD));
        }
    }
}

#[test]
fn a_lab_replaced_from_outside_is_a_copy_and_both_texts_survive() {
    for outside in [BUNDLED_PLAYBOOKS, "version: 1\nplaybooks: { out: {} }\n"] {
        let folder = Folder::new();
        let live = folder.live();
        folder.put("alethe-playbooks.yaml", MINE);
        select(&live, Lab).expect("lab");
        folder.put("alethe-playbooks.yaml", outside);
        assert_eq!(set_of(&live), Custom);

        let switched = select(&live, Lab).expect("lab again");
        assert!(switched.kept.is_some());
        assert!(folder.holds(MINE) && folder.holds(outside));
        assert_eq!(
            select(&live, Custom).expect("custom").text.as_deref(),
            Some(outside)
        );
    }
}

#[test]
fn a_different_stored_copy_is_numbered_instead_of_replaced() {
    let folder = Folder::new();
    let live = folder.live();
    let texts = ["a: 1\n", "a: 2\n", "a: 3\n"];
    folder.put("alethe-playbooks.custom.yaml", texts[0]);
    for (n, text) in texts.iter().enumerate().skip(1) {
        folder.put("alethe-playbooks.yaml", text);
        let kept = select(&live, Alethe).expect("alethe").kept;
        let aside = folder.file(&format!("alethe-playbooks.custom.{n}.yaml"));
        assert_eq!(kept, Some(aside.display().to_string()));
    }
    assert!(texts.iter().all(|text| folder.holds(text)));
}

#[test]
fn only_an_untouched_lab_receives_the_new_bundled_one() {
    let folder = Folder::new();
    let live = folder.live();
    let older = marked_with("version: 1\nplaybooks: {}\n");
    folder.put("alethe-playbooks.yaml", &older);
    assert_eq!(load(&live).expect("load").text, Some(lf(BUNDLED_LAB)));

    let edited = older.replace("{}", "{ mine: {} }");
    folder.put("alethe-playbooks.yaml", &edited);
    load(&live).expect("edited");
    assert_eq!(folder.get("alethe-playbooks.yaml"), Some(edited));

    let crlf = untouched_lab().replace('\n', "\r\n");
    folder.put("alethe-playbooks.yaml", &crlf);
    load(&live).expect("first");
    load(&live).expect("second");
    assert_eq!(folder.get("alethe-playbooks.yaml"), Some(crlf));
}

#[test]
fn a_file_that_is_not_text_or_is_empty_travels_byte_for_byte() {
    let utf16: Vec<u8> = [0xFF, 0xFE, b'a', 0, b':', 0].to_vec();
    for bytes in [utf16, Vec::new()] {
        let folder = Folder::new();
        let live = folder.live();
        folder.put("alethe-playbooks.yaml", &bytes);
        let read = load(&live).expect("read");
        assert_eq!(read.set, Custom);
        assert!(read.has_copy);
        assert_eq!(read.text, String::from_utf8(bytes.clone()).ok());

        select(&live, Lab).expect("lab");
        let back = select(&live, Custom).expect("custom");
        assert_eq!(back.set, Custom);
        assert_eq!(std::fs::read(&live).expect("live"), bytes);

        let reset = restore(&live, &version(&live)).expect("restore");
        assert_eq!(reset.text.as_deref(), Some(BUNDLED_PLAYBOOKS));
        assert_eq!(
            std::fs::read(live.with_extension("yaml.bak")).expect("backup"),
            bytes
        );
    }
}

#[test]
fn restoring_the_lab_brings_the_bundled_one_back() {
    let folder = Folder::new();
    let live = folder.live();
    select(&live, Lab).expect("lab");
    save(&live, "a: [\n", &version(&live)).expect("save");
    let restored = restore(&live, &version(&live)).expect("restore");
    assert_eq!(restored.set, Lab);
    assert_eq!(restored.text, Some(lf(BUNDLED_LAB)));
    assert_eq!(
        folder.get("alethe-playbooks.yaml.bak"),
        Some(format!("{MARKER}\na: [\n"))
    );
}

#[test]
fn a_second_restore_keeps_what_the_first_one_backed_up() {
    let folder = Folder::new();
    let live = folder.live();
    folder.put("alethe-playbooks.yaml", MINE);
    restore(&live, &version(&live)).expect("restore copy");
    select(&live, Lab).expect("lab");
    save(&live, "a: lab\n", &version(&live)).expect("save");
    restore(&live, &version(&live)).expect("restore lab");
    assert_eq!(
        folder.get("alethe-playbooks.yaml.bak"),
        Some(format!("{MARKER}\na: lab\n"))
    );
    assert_eq!(
        folder.get("alethe-playbooks.yaml.1.bak").as_deref(),
        Some(MINE)
    );
}

#[test]
fn saving_drops_a_stray_marker_and_makes_the_original_a_copy() {
    for set in [Alethe, Custom] {
        let folder = Folder::new();
        let live = folder.live();
        if set == Custom {
            folder.put("alethe-playbooks.yaml", MINE);
        }
        let saved = save(&live, &format!("{MARKER}\r\na: 1\n"), &version(&live)).expect("save");
        assert_eq!(saved.set, Custom);
        assert_eq!(
            folder.get("alethe-playbooks.yaml").as_deref(),
            Some("a: 1\n")
        );
    }
}

#[test]
fn refused_changes_write_nothing() {
    let folder = Folder::new();
    let live = folder.live();
    assert_eq!(select(&live, Custom).unwrap_err(), "playbook_set_missing");
    assert!(!live.exists());

    folder.put("alethe-playbooks.custom.yaml", MINE);
    assert_eq!(
        save(&live, "a: 1\n", "").unwrap_err(),
        "playbook_copy_exists"
    );
    assert!(!live.exists());

    let lab = untouched_lab();
    folder.put("alethe-playbooks.yaml", &lab);
    assert_eq!(
        save(&live, &format!("{MARKER}\n  \n"), &version(&live)).unwrap_err(),
        "invalid_playbooks"
    );
    assert_eq!(folder.get("alethe-playbooks.yaml"), Some(lab));
}

#[test]
fn an_outside_edit_of_the_same_set_is_not_overwritten() {
    for (seen, outside) in [
        (None, "a: outside\n".to_string()),
        (Some("a: 1\n".to_string()), "a: outside\n".to_string()),
        (
            Some(format!("{MARKER}\na: 1\n")),
            format!("{MARKER}\na: outside\n"),
        ),
    ] {
        let folder = Folder::new();
        let live = folder.live();
        if let Some(text) = &seen {
            folder.put("alethe-playbooks.yaml", text);
        }
        let loaded = version(&live);
        assert_eq!(loaded.len(), if seen.is_some() { 64 } else { 0 });
        folder.put("alethe-playbooks.yaml", &outside);

        let refused = "playbook_set_changed";
        assert_eq!(save(&live, "a: screen\n", &loaded).unwrap_err(), refused);
        assert_eq!(restore(&live, &loaded).unwrap_err(), refused);
        assert_eq!(folder.get("alethe-playbooks.yaml"), Some(outside));
        assert!(!folder.file("alethe-playbooks.yaml.bak").exists());

        save(&live, "a: screen\n", &version(&live)).expect("reread");
        assert!(folder.holds(&folder.get("alethe-playbooks.yaml").expect("live")));
        assert!(folder
            .get("alethe-playbooks.yaml")
            .is_some_and(|text| text.ends_with("a: screen\n")));
    }
}

#[test]
fn a_leading_tilde_in_both_variables_is_the_persons_folder() {
    const CHILD: &str = "ALETHE_TEST_TILDE_CHILD";
    let home = PathBuf::from(std::env::var_os(HOME_ENV).expect("home"));
    if std::env::var_os(CHILD).is_some() {
        assert_eq!(
            skill_policy_path().expect("policy"),
            home.join("pasta/policy.json")
        );
        assert_eq!(
            skill_playbooks_path().expect("playbooks"),
            home.join("pasta/books.yaml")
        );
        return;
    }
    assert_eq!(
        expand_home("~someone/x".into()),
        PathBuf::from("~someone/x")
    );

    // A child process, because the variables are process-wide and other tests run beside this one.
    let output = command(std::env::current_exe().expect("test binary"))
        .args([
            "--exact",
            "orchestrator::playbook_sets_tests::a_leading_tilde_in_both_variables_is_the_persons_folder",
        ])
        .env(CHILD, "1")
        .env("ALETHE_ORCHESTRATE_POLICY", "~/pasta/policy.json")
        .env("ALETHE_ORCHESTRATE_PLAYBOOKS", "~/pasta/books.yaml")
        .output()
        .expect("child test");
    let report = String::from_utf8_lossy(&output.stdout);
    assert!(report.contains("1 passed"), "{report}");
}

fn loaded_playbooks(core: &Core) -> String {
    let call = json!({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "alethe_playbooks", "arguments": {} }
    });
    crate::orchestrator_core::handle_mcp_body(core, &call.to_string(), None).expect("listing")
}

fn settings(role: &str) -> OrchestrationSettings {
    serde_json::from_value(json!({
        "maxConcurrent": 2,
        "defaultTimeoutSeconds": 0,
        "roles": [{ "name": role, "agent": "codex" }]
    }))
    .expect("settings")
}

fn document(book: &str) -> Value {
    json!({ "version": 1, "playbooks": { book: { "phases": [{ "id": "x" }] } } })
}

#[test]
fn roles_and_their_playbooks_become_visible_together() {
    let core = Core::default();
    // The caller stops in `persist`, after the settings are released and before anything later.
    let store = core.lock_store();
    let applying = core.clone();
    let call = std::thread::spawn(move || {
        super::apply_playbooks(
            &applying,
            document("new-book"),
            Some(settings("new")),
            None,
            || {},
        )
    });
    while core.snapshot()["roles"][0].is_null() {
        std::thread::yield_now();
    }
    let listing = loaded_playbooks(&core);
    drop(store);
    call.join().expect("thread").expect("apply");
    assert!(listing.contains("new-book"), "{listing}");
}

#[test]
fn stale_settings_change_neither_roles_nor_playbooks() {
    let core = Core::default();
    let mut restored = 0;
    for (name, sequence) in [("newer", 2), ("older", 1)] {
        super::apply_playbooks(
            &core,
            document(&format!("{name}-book")),
            Some(settings(name)),
            Some(sequence),
            || restored += 1,
        )
        .expect("apply");
    }
    assert_eq!(restored, 1);
    assert_eq!(core.snapshot()["roles"][0]["name"], json!("newer"));
    let listing = loaded_playbooks(&core);
    assert!(listing.contains("newer-book") && !listing.contains("older-book"));

    // Without settings there is no stamp to lose against, and the roles stay.
    super::apply_playbooks(&core, document("plain-book"), None, Some(1), || {
        restored += 1
    })
    .expect("apply");
    assert_eq!(restored, 1);
    assert!(loaded_playbooks(&core).contains("plain-book"));
    assert_eq!(core.snapshot()["roles"][0]["name"], json!("newer"));
}
