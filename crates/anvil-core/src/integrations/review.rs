//! Review a generated settings file against the selected local target. No values
//! or unrelated field names from the existing file cross the command boundary.
use super::{GeneratedFile, WriteOutcome, merge_json, strip_jsonc};
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Create,
    Merge,
    Replace,
    Unchanged,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Difference {
    Missing,
    Different,
    Match,
    Structure,
}

#[derive(Debug, Serialize)]
pub struct Change {
    /// JSON Pointer made only from keys that are present in the generated file.
    pub field: String,
    pub state: Difference,
}

#[derive(Debug, Serialize)]
pub struct Review {
    pub path: String,
    pub action: Action,
    pub previous_bytes: Option<usize>,
    pub proposed_bytes: usize,
    pub backup: Option<String>,
    pub changes: Vec<Change>,
    /// Number of untouched branches when merging, without revealing their names.
    pub kept: usize,
    pub blocked: Option<&'static str>,
    /// Binds confirmation to this destination, previous contents, backup slot and generated file.
    pub revision: String,
}

struct Plan {
    review: Review,
    path: PathBuf,
    backup: Option<PathBuf>,
    previous: Option<String>,
    proposed: String,
    merged: bool,
}

fn invalid(message: &str) -> Error {
    Error::Invalid(message.into())
}

/// Windows accepts mixed leading separators for network paths. Check both
/// the supplied path and its canonical parent, which can traverse a junction.
fn local_path(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        return matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_));
    }
    !matches!(path.as_os_str().as_encoded_bytes(), [b'/' | b'\\', b'/' | b'\\', ..])
}

/// File writes are for the configuration types and source examples rendered by
/// the app. In particular a shell snippet cannot be saved as a configuration.
fn target(path: &Path, file: &GeneratedFile) -> Result<PathBuf> {
    let raw = path.to_str().ok_or_else(|| invalid("Use a Unicode file name."))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| invalid("Choose a file to save to."))?;
    if !local_path(path)
        || raw.ends_with(['/', '\\'])
        || name.contains(':')
        || raw
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        return Err(invalid("Choose a local file path without control characters."));
    }
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let ok = match file.language.as_str() {
        "json" => matches!(ext.as_str(), "json" | "jsonc"),
        "yaml" => matches!(ext.as_str(), "yaml" | "yml"),
        "python" => ext == "py",
        "typescript" => matches!(ext.as_str(), "ts" | "mts"),
        _ => false,
    };
    if !ok {
        return Err(invalid(
            "Use a file extension matching the generated settings. Terminal examples are for copying only.",
        ));
    }
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let parent = parent
        .canonicalize()
        .map_err(|_| invalid("Choose an existing folder that Anvil can open."))?;
    if !local_path(&parent) || !parent.is_dir() {
        return Err(invalid("Choose an existing folder."));
    }
    // A parent alias must resolve to the location shown to the user. A file
    // symlink itself must never be followed to inspect or replace another file.
    Ok(parent.join(name))
}

fn read(path: &Path) -> Result<(Option<String>, bool)> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, false)),
        Err(e) => return Err(e.into()),
        Ok(m) => m,
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(invalid(
            "Choose a regular local file. Folders, links and devices are left alone.",
        ));
    }
    if meta.len() > LIMIT {
        return Err(invalid("This file exceeds 4 MiB. Review it manually."));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(invalid("This file exceeds 4 MiB. Review it manually."));
    }
    let text = String::from_utf8(bytes).map_err(|_| invalid("This file is not UTF-8. Review it manually."))?;
    Ok((Some(text), meta.permissions().readonly()))
}

// A serde_json map would silently discard duplicate fields. Reject duplicates
// recursively before calculating a merge, including equivalent escaped names.
struct Unique;
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Check;
        impl<'de> serde::de::Visitor<'de> for Check {
            type Value = Unique;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an unambiguous JSON value")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> std::result::Result<Unique, A::Error> {
                let mut keys = HashSet::new();
                while let Some(key) = map.next_key::<String>()? {
                    if !keys.insert(key) {
                        return Err(serde::de::Error::custom("duplicate key"));
                    }
                    map.next_value::<Unique>()?;
                }
                Ok(Unique)
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Unique, A::Error> {
                while seq.next_element::<Unique>()?.is_some() {}
                Ok(Unique)
            }
            fn visit_unit<E>(self) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
            fn visit_str<E>(self, _: &str) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
            fn visit_bool<E>(self, _: bool) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
            fn visit_i64<E>(self, _: i64) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
            fn visit_u64<E>(self, _: u64) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
            fn visit_f64<E>(self, _: f64) -> std::result::Result<Unique, E> {
                Ok(Unique)
            }
        }
        d.deserialize_any(Check)
    }
}

fn compare(old: Option<&Value>, new: &Value, pointer: &str, changes: &mut Vec<Change>, kept: &mut usize) {
    if let Some(fields) = new.as_object().filter(|o| !o.is_empty() && old.is_none_or(Value::is_object)) {
        if let Some(existing) = old.and_then(Value::as_object) {
            *kept += existing.keys().filter(|k| !fields.contains_key(*k)).count();
        }
        for (key, value) in fields {
            let segment = key.replace('~', "~0").replace('/', "~1");
            compare(
                old.and_then(|v| v.get(key)),
                value,
                &format!("{pointer}/{segment}"),
                changes,
                kept,
            );
        }
        return;
    }
    let state = match old {
        None => Difference::Missing,
        Some(Value::Object(fields)) if new.as_object().is_some_and(|obj| obj.is_empty()) => {
            // Merging an empty object preserves every existing child.
            *kept += fields.len();
            Difference::Match
        }
        Some(v) if v == new => Difference::Match,
        Some(v) if v.is_array() || v.is_object() || new.is_array() || new.is_object() => Difference::Structure,
        _ => Difference::Different,
    };
    changes.push(Change {
        field: pointer.into(),
        state,
    });
}

fn display(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

fn prepare(path: &Path, file: &GeneratedFile) -> Result<Plan> {
    let path = target(path, file)?;
    let (previous, readonly) = read(&path)?;
    let mut proposed = file.content.clone();
    let mut changes = Vec::new();
    let mut kept = 0;
    let mut merged = false;
    let mut blocked = readonly.then_some("The target is read-only. Choose another file or make the changes manually.");
    if file.merge && file.language == "json" {
        let add: Value = serde_json::from_str(&file.content)?;
        if !add.is_object() {
            return Err(invalid("The generated settings must be a JSON object."));
        }
        if let Some(old) = previous.as_deref().filter(|s| !s.trim().is_empty()) {
            let (plain, comments) = strip_jsonc(old);
            let mut base: Value = serde_json::from_str(&plain)
                .map_err(|_| invalid("The selected file is not valid JSON. Fix it before merging."))?;
            serde_json::from_str::<Unique>(&plain)
                .map_err(|_| invalid("The selected file has duplicate JSON keys. Resolve them before merging."))?;
            if !base.is_object() {
                return Err(invalid("The selected file does not hold a JSON object."));
            }
            compare(Some(&base), &add, "", &mut changes, &mut kept);
            let original = base.clone();
            merge_json(&mut base, &add);
            proposed = if original == base {
                old.into()
            } else {
                serde_json::to_string_pretty(&base)? + "\n"
            };
            merged = true;
            if comments && proposed != old {
                blocked = Some("This file has comments. Copy the relevant fields into it manually to preserve them.");
            }
        } else {
            compare(None, &add, "", &mut changes, &mut kept);
        }
    }
    if proposed.len() as u64 > LIMIT {
        return Err(invalid("The result exceeds 4 MiB. Review it manually."));
    }
    let action = match previous.as_deref() {
        None => Action::Create,
        Some(old) if old == proposed => Action::Unchanged,
        _ if merged => Action::Merge,
        _ => Action::Replace,
    };
    let backup = (previous.is_some() && action != Action::Unchanged && blocked.is_none()).then(|| super::backup_path(&path));
    let mut hash = Sha256::new();
    for item in [
        path.as_os_str().as_encoded_bytes(),
        backup.as_deref().unwrap_or(Path::new("")).as_os_str().as_encoded_bytes(),
        previous.as_deref().unwrap_or("").as_bytes(),
        proposed.as_bytes(),
        file.content.as_bytes(),
    ] {
        hash.update((item.len() as u64).to_le_bytes());
        hash.update(item);
    }
    hash.update([u8::from(previous.is_some()), u8::from(file.merge)]);
    let review = Review {
        action,
        path: display(&path),
        previous_bytes: previous.as_ref().map(String::len),
        proposed_bytes: proposed.len(),
        backup: backup.as_deref().map(display),
        changes,
        kept,
        blocked,
        revision: crate::library::shared::hex(&hash.finalize()),
    };
    Ok(Plan {
        path,
        backup,
        previous,
        proposed,
        merged,
        review,
    })
}

pub fn inspect(path: &Path, file: &GeneratedFile) -> Result<Review> {
    Ok(prepare(path, file)?.review)
}

fn create(path: &Path, data: &[u8]) -> Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut out = opts.open(path)?;
    if let Err(e) = out.write_all(data).and_then(|_| out.sync_all()) {
        drop(out);
        let _ = fs::remove_file(path);
        return Err(e.into());
    }
    Ok(())
}

pub fn apply(path: &Path, file: &GeneratedFile, revision: &str) -> Result<WriteOutcome> {
    let plan = prepare(path, file)?;
    if revision != plan.review.revision {
        return Err(invalid(
            "The destination, backup or settings changed. Review the file again before saving.",
        ));
    }
    commit(plan)
}

pub(super) fn write(path: &Path, file: &GeneratedFile) -> Result<WriteOutcome> {
    commit(prepare(path, file)?)
}

fn commit(plan: Plan) -> Result<WriteOutcome> {
    let Plan {
        review,
        path,
        backup,
        previous,
        proposed,
        merged,
    } = plan;
    let unchanged = review.action == Action::Unchanged;
    if !unchanged {
        if let Some(reason) = review.blocked {
            return Err(invalid(reason));
        }
        if let (Some(old), Some(b)) = (previous.as_deref(), backup) {
            create(&b, old.as_bytes())?;
            let tmp = path.with_file_name(format!(".anvil-{}.tmp", uuid::Uuid::new_v4()));
            create(&tmp, proposed.as_bytes())
                .map_err(|e| Error::Other(format!("{e} Previous content was backed up to {}.", display(&b))))?;
            let replace = || -> Result<()> {
                let (now, readonly) = read(&path)?;
                if now != previous || readonly {
                    return Err(invalid("The file changed while saving. Review it again."));
                }
                fs::rename(&tmp, &path)?;
                Ok(())
            };
            if let Err(e) = replace() {
                let _ = fs::remove_file(&tmp);
                return Err(Error::Other(format!(
                    "{e} Previous content was backed up to {}.",
                    display(&b)
                )));
            }
        } else {
            create(&path, proposed.as_bytes())?;
        }
    }
    Ok(WriteOutcome {
        path: review.path,
        backup: review.backup,
        unchanged,
        merged,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::tempdir;

    fn file(content: &str) -> GeneratedFile {
        GeneratedFile {
            language: "json".into(),
            path_hint: "settings.json".into(),
            content: content.into(),
            merge: true,
        }
    }

    #[test]
    fn inspect_explains_changes_and_retained_branches_without_exposing_user_values() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let old = r#"{"env":{"private-name":"private-value","token":"prior-secret","model":"q"},"extra":{"credential":"secret"},"list":[1]}"#;
        fs::write(&path, old).unwrap();
        let settings = file(r#"{"env":{"token":"future-secret","model":"q","x/y":12},"list":[2]}"#);
        let review = inspect(&path, &settings).unwrap();
        assert_eq!(review.action, Action::Merge);
        assert_eq!(review.kept, 2);
        assert_eq!(review.changes.len(), 4);
        for (pointer, state) in [
            ("/env/token", Difference::Different),
            ("/env/model", Difference::Match),
            ("/env/x~1y", Difference::Missing),
            ("/list", Difference::Structure),
        ] {
            assert!(review.changes.iter().any(|c| c.field == pointer && c.state == state));
        }
        let serialized = serde_json::to_string(&review).unwrap();
        for hidden in ["private-name", "private-value", "prior-secret", "future-secret", "credential"] {
            assert!(!serialized.contains(hidden));
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        let saved = apply(&path, &settings, &review.revision).unwrap();
        assert_eq!(fs::read_to_string(saved.backup.unwrap()).unwrap(), old);
        let merged: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(merged["env"]["private-name"], "private-value");
        assert_eq!(merged["list"], json!([2]));
    }

    #[test]
    fn network_and_device_prefixes_are_never_local() {
        for name in [
            r"//share/server/file.json",
            r"\\share\server\file.json",
            r"/\share\server\file.json",
            r"\/share/server/file.json",
            r"\\?\UNC\share\server\file.json",
            r"\\.\device\file.json",
        ] {
            assert!(!local_path(Path::new(name)), "{name}");
        }
        assert!(local_path(Path::new("settings.json")));
        assert!(local_path(Path::new(r"C:\settings.json")));
        #[cfg(windows)]
        assert!(local_path(Path::new(r"\\?\C:\settings.json")));
    }

    #[test]
    fn an_empty_generated_mcp_group_preserves_every_existing_server() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        let old = r#"{"mcpServers":{"first":{},"second":{}},"other":true}"#;
        fs::write(&path, old).unwrap();
        let review = inspect(&path, &file(r#"{"mcpServers":{}}"#)).unwrap();
        assert_eq!(review.action, Action::Unchanged);
        assert_eq!(review.kept, 3);
        assert_eq!(review.changes[0].field, "/mcpServers");
        assert_eq!(review.changes[0].state, Difference::Match);
        let changed = inspect(&path, &file(r#"{"mcpServers":{},"other":false}"#)).unwrap();
        assert_eq!(changed.action, Action::Merge);
        assert_eq!(changed.kept, 2);
        assert!(!changed.changes.iter().any(|c| c.state == Difference::Structure));
        let missing = inspect(&path, &file(r#"{"new":{}}"#)).unwrap();
        assert_eq!(missing.changes[0].state, Difference::Missing);
        let scalar = inspect(&path, &file(r#"{"other":{}}"#)).unwrap();
        assert_eq!(scalar.changes[0].state, Difference::Structure);
    }

    #[test]
    fn matching_json_keeps_formatting_comments_and_trailing_commas() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("settings.jsonc");
        let old = "// keep my note\n{\"a\": 1, \"keep\": 2,}\n";
        fs::write(&path, old).unwrap();
        let settings = file(r#"{"a":1}"#);
        let review = inspect(&path, &settings).unwrap();
        assert_eq!(review.action, Action::Unchanged);
        assert!(apply(&path, &settings, &review.revision).unwrap().unchanged);
        let other = file(r#"{"a":2}"#);
        let blocked = inspect(&path, &other).unwrap();
        assert!(blocked.blocked.unwrap().contains("comments"));
        assert!(apply(&path, &other, &blocked.revision).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn stale_data_target_new_file_and_busy_backup_must_be_reviewed_again() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("app.json");
        let other = dir.path().join("other.json");
        let settings = file(r#"{"a":1}"#);
        let first = inspect(&path, &settings).unwrap();
        assert_eq!(first.action, Action::Create);
        assert!(apply(&other, &settings, &first.revision).is_err());
        assert!(apply(&path, &file(r#"{"a":2}"#), &first.revision).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        fs::write(&path, "{}").unwrap();
        assert!(apply(&path, &settings, &first.revision).is_err());
        let second = inspect(&path, &settings).unwrap();
        let changed = r#"{"changed":true}"#;
        fs::write(&path, changed).unwrap();
        assert!(apply(&path, &settings, &second.revision).is_err());
        let third = inspect(&path, &settings).unwrap();
        let backup = third.backup.unwrap();
        fs::write(&backup, "unrelated").unwrap();
        assert!(apply(&path, &settings, &third.revision).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        assert_eq!(fs::read_to_string(&backup).unwrap(), "unrelated");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn refuse_ambiguous_duplicate_and_invalid_json_without_echoing_it() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("app.json");
        for old in [r#"{"private":[{"key":1,"k\u0065y":2}]}"#, r#"["private"]"#, "private"] {
            fs::write(&path, old).unwrap();
            let err = inspect(&path, &file("{}")).unwrap_err().to_string();
            assert!(!err.contains("private"));
            assert_eq!(fs::read_to_string(&path).unwrap(), old);
        }
    }

    #[test]
    fn refuse_unsupported_file_types_and_overlarge_or_non_utf8_sources() {
        let dir = tempdir().unwrap();
        let settings = file("{}");
        for name in ["wrong.yml", "script.sh", "file:stream.json", "a\nb.json", "missing/app.json"] {
            assert!(inspect(&dir.path().join(name), &settings).is_err());
        }
        let path = dir.path().join("settings.json");
        let script = GeneratedFile {
            language: "bash".into(),
            ..settings.clone()
        };
        assert!(inspect(&path, &script).is_err());
        fs::write(&path, [0xff]).unwrap();
        assert!(inspect(&path, &settings).is_err());
        fs::File::create(&path).unwrap().set_len(LIMIT + 1).unwrap();
        assert!(inspect(&path, &settings).is_err());
    }

    #[test]
    fn non_json_replacement_requires_review_and_keeps_the_original() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("settings.yaml");
        let settings = GeneratedFile {
            language: "yaml".into(),
            merge: false,
            ..file("model: two\n")
        };
        fs::write(&path, "model: one\n").unwrap();
        let review = inspect(&path, &settings).unwrap();
        assert_eq!(review.action, Action::Replace);
        assert_eq!(review.previous_bytes, Some(11));
        assert_eq!(review.proposed_bytes, 11);
        assert!(review.changes.is_empty());
        let written = apply(&path, &settings, &review.revision).unwrap();
        let backup = written.backup.unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "model: one\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), "model: two\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for location in [path.as_path(), Path::new(&backup)] {
                assert_eq!(fs::metadata(location).unwrap().permissions().mode() & 0o077, 0);
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_link_targets_and_skips_dangling_backup_links() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = file(r#"{"a":1}"#);
        let other = dir.path().join("untouched");
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(inspect(&path, &settings).is_err());
        fs::remove_file(&path).unwrap();
        fs::write(&path, "{}").unwrap();
        std::os::unix::fs::symlink(&other, super::super::backup_path(&path)).unwrap();
        let review = inspect(&path, &settings).unwrap();
        assert!(review.backup.as_ref().unwrap().ends_with("anvil-backup-2"));
        apply(&path, &settings, &review.revision).unwrap();
        assert!(!other.exists());
    }
}
