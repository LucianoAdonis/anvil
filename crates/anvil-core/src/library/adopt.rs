//! Adopt the model folders engines already use (LM Studio, `C:\ai\models`, extra folders) into
//! the Anvil library without copying a byte.
//!
//! Two ways, both ending with one file reachable from both places:
//! - `Link` (default): a hard link to the engine's file is added to the library. Nothing in the
//!   engine's folder changes.
//! - `MoveAndLinkBack` (only with the user's confirmation): the file is moved into the library
//!   (a rename on the same drive, instant) and a hard link is put back where it was, so the
//!   engine still finds it. If linking back fails, the move is undone.
//!
//! Every link is verified to be the same file (same volume and file id) before it is reported
//! as done. Files on another drive cannot be hard-linked; they are left where they are (the
//! library already scans those folders).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::scan::LibraryFile;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AdoptStatus {
    /// Can be adopted.
    Ready,
    /// The library already has this very file (a hard link of it).
    InLibrary,
    /// The library has a different file at that place; compare them before doing anything.
    Conflict,
    /// Another copy of this file is adopted first; this one then shows up as a duplicate.
    Duplicate,
    /// On another drive than the library: a hard link is impossible.
    OtherDrive,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AdoptMode {
    Link,
    MoveAndLinkBack,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AdoptCandidate {
    pub path: String,
    pub root: String,
    pub repo: Option<String>,
    pub file_name: String,
    pub size: u64,
    /// Where it would appear in the library.
    pub target: String,
    pub status: AdoptStatus,
    pub mmproj: bool,
    pub extra_shard: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AdoptOutcome {
    pub source: String,
    pub target: String,
    pub mode: AdoptMode,
    /// Both paths were checked to be the same file.
    pub verified: bool,
}

fn safe_component(s: &str) -> Option<&str> {
    (!s.is_empty() && s != "." && s != ".." && !s.contains(['/', '\\', ':'])).then_some(s)
}

/// Where a file from an engine folder goes in the library: `<library>/<publisher>/<repo>/<file>`
/// when its folder mirrors Hugging Face, else `<library>/adopted/<engine folder name>/<file>`.
pub fn target_for(file: &LibraryFile, library_root: &Path) -> PathBuf {
    let repo_parts: Option<Vec<&str>> = file
        .repo
        .as_deref()
        .map(|r| r.split('/').collect::<Vec<_>>())
        .filter(|p| p.len() == 2 && p.iter().all(|c| safe_component(c).is_some()));
    let dir = match repo_parts {
        Some(p) => library_root.join(p[0]).join(p[1]),
        None => {
            let root_name = Path::new(&file.root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "folder".into());
            let parent = Path::new(&file.root).parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string());
            let name = match parent {
                Some(p) if !p.is_empty() => format!("{}-{}", p.trim_start_matches('.'), root_name),
                _ => root_name,
            };
            library_root.join("adopted").join(name.replace(['/', '\\', ':'], "_"))
        }
    };
    dir.join(&file.file_name)
}

/// What adopting each file outside the library would do. `is_same(a, b)` tells whether two
/// existing paths are the same file; `same_drive(a, b)` whether a hard link between them is
/// possible. Files already under `library_root` are left out. Sorted by root, then path.
pub fn plan(
    files: &[LibraryFile],
    library_root: &Path,
    is_same: impl Fn(&Path, &Path) -> bool,
    same_drive: impl Fn(&Path, &Path) -> bool,
) -> Vec<AdoptCandidate> {
    let mut sorted: Vec<&LibraryFile> = files.iter().filter(|f| !Path::new(&f.path).starts_with(library_root)).collect();
    sorted.sort_by(|a, b| a.root.cmp(&b.root).then_with(|| a.path.cmp(&b.path)));
    let mut claimed: BTreeMap<String, String> = BTreeMap::new();
    let mut out = Vec::new();
    for f in sorted {
        let target = target_for(f, library_root);
        let key = target.display().to_string().to_lowercase();
        let src = Path::new(&f.path);
        let status = if target.exists() {
            if is_same(src, &target) { AdoptStatus::InLibrary } else { AdoptStatus::Conflict }
        } else if !same_drive(src, library_root) {
            AdoptStatus::OtherDrive
        } else if let Some(first) = claimed.get(&key) {
            if is_same(src, Path::new(first)) { AdoptStatus::InLibrary } else { AdoptStatus::Duplicate }
        } else {
            claimed.insert(key, f.path.clone());
            AdoptStatus::Ready
        };
        out.push(AdoptCandidate {
            path: f.path.clone(),
            root: f.root.clone(),
            repo: f.repo.clone(),
            file_name: f.file_name.clone(),
            size: f.size,
            target: target.display().to_string(),
            status,
            mmproj: f.mmproj,
            extra_shard: f.extra_shard,
        });
    }
    out
}

/// True when both paths name the same file on disk (hard links included).
pub fn is_same_file(a: &Path, b: &Path) -> bool {
    same_file::is_same_file(a, b).unwrap_or(false)
}

/// True when `a` and `b` are on the same volume, so a hard link or an instant move is possible.
pub fn same_drive(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (std::fs::metadata(a), std::fs::metadata(b)) {
            (Ok(x), Ok(y)) => x.dev() == y.dev(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let root = |p: &Path| {
            std::fs::canonicalize(p).ok().and_then(|c| c.components().next().map(|c| c.as_os_str().to_string_lossy().to_lowercase()))
        };
        matches!((root(a), root(b)), (Some(x), Some(y)) if x == y)
    }
}

/// Adopt one file (see the module docs). `confirmed` must be true for `MoveAndLinkBack`.
/// Never overwrites anything: an existing different file at `target` is an error.
pub fn adopt(source: &Path, target: &Path, mode: AdoptMode, confirmed: bool) -> Result<AdoptOutcome> {
    if !source.is_file() {
        return Err(Error::Invalid(format!("{} is not a file", source.display())));
    }
    let outcome = |verified| AdoptOutcome {
        source: source.display().to_string(),
        target: target.display().to_string(),
        mode,
        verified,
    };
    if target.exists() {
        return if is_same_file(source, target) {
            Ok(outcome(true))
        } else {
            Err(Error::Invalid(format!("{} already exists and is a different file", target.display())))
        };
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match mode {
        AdoptMode::Link => {
            // Link the file a symlink points to, not the symlink (a relative one would break).
            let real = std::fs::canonicalize(source)?;
            std::fs::hard_link(&real, target).map_err(|e| Error::Other(format!("could not hard-link (different drive?): {e}")))?;
            if !is_same_file(source, target) {
                // We created `target` a moment ago; it is only a link, the data stays in `source`.
                let _ = std::fs::remove_file(target);
                return Err(Error::Other("the link could not be verified; nothing was changed".into()));
            }
            Ok(outcome(true))
        }
        AdoptMode::MoveAndLinkBack => {
            if !confirmed {
                return Err(Error::Invalid("moving a file needs the user's confirmation".into()));
            }
            if std::fs::symlink_metadata(source).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(Error::Invalid(format!("{} is a link to another file; adopt it with Link instead", source.display())));
            }
            if !same_drive(source, target.parent().unwrap_or(target)) {
                return Err(Error::Invalid("the library is on another drive; moving would copy the file".into()));
            }
            std::fs::rename(source, target)?;
            let back = std::fs::hard_link(target, source);
            if back.is_err() || !is_same_file(source, target) {
                if !source.exists() {
                    std::fs::rename(target, source)?;
                }
                return Err(Error::Other(format!(
                    "could not link the file back into {}; the move was undone",
                    source.parent().map(|p| p.display().to_string()).unwrap_or_default()
                )));
            }
            Ok(outcome(true))
        }
    }
}

// ─── SHA-256 cache ───

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HashEntry {
    pub size: u64,
    /// Modification time, nanoseconds since the Unix epoch.
    pub modified: u128,
    pub sha256: String,
}

/// SHA-256 of model files keyed by path, valid while size and modification time match, so a
/// 20 GB file is hashed once.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct HashCache {
    pub entries: BTreeMap<String, HashEntry>,
}

fn stamp(path: &Path) -> Result<(u64, u128)> {
    let m = std::fs::metadata(path)?;
    let modified = m.modified()?.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    Ok((m.len(), modified))
}

impl HashCache {
    pub fn load(path: &Path) -> HashCache {
        std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        crate::store::write_atomic(path, serde_json::to_string_pretty(self)?.as_bytes())
    }

    /// The cached hash when the file has not changed since it was hashed.
    pub fn lookup(&self, path: &Path) -> Option<String> {
        let e = self.entries.get(&path.display().to_string())?;
        let (size, modified) = stamp(path).ok()?;
        (e.size == size && e.modified == modified).then(|| e.sha256.clone())
    }

    /// Hash `path` unless the cache already knows it.
    pub fn hash(&mut self, path: &Path) -> Result<String> {
        if let Some(h) = self.lookup(path) {
            return Ok(h);
        }
        let (size, modified) = stamp(path)?;
        let sha256 = super::shared::sha256_file(path)?;
        self.entries.insert(path.display().to_string(), HashEntry { size, modified, sha256: sha256.clone() });
        Ok(sha256)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lf(path: &Path, root: &Path, repo: Option<&str>) -> LibraryFile {
        LibraryFile {
            path: path.display().to_string(),
            root: root.display().to_string(),
            repo: repo.map(str::to_string),
            file_name: path.file_name().unwrap().to_string_lossy().to_string(),
            size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
            mmproj: false,
            extra_shard: false,
            model_size: 0,
            shards: 1,
            ..Default::default()
        }
    }

    fn write(p: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    #[test]
    fn targets_mirror_the_repo_or_go_under_adopted() {
        let lib = Path::new("/home/me/Anvil/models");
        let f = LibraryFile {
            path: "/home/me/.lmstudio/models/unsloth/Q/q.gguf".into(),
            root: "/home/me/.lmstudio/models".into(),
            repo: Some("unsloth/Q".into()),
            file_name: "q.gguf".into(),
            size: 1,
            mmproj: false,
            extra_shard: false,
            model_size: 0,
            shards: 1,
            ..Default::default()
        };
        assert_eq!(target_for(&f, lib), lib.join("unsloth").join("Q").join("q.gguf"));
        let loose = LibraryFile { repo: None, path: "/home/me/.lmstudio/models/loose.gguf".into(), file_name: "loose.gguf".into(), ..f.clone() };
        assert_eq!(target_for(&loose, lib), lib.join("adopted").join("lmstudio-models").join("loose.gguf"));
        let evil = LibraryFile { repo: Some("../..".into()), ..f };
        assert!(target_for(&evil, lib).starts_with(lib.join("adopted")));
    }

    #[test]
    fn plans_each_file() {
        let d = tempfile::tempdir().unwrap();
        let lib = d.path().join("lib");
        let lm = d.path().join("lm");
        let ai = d.path().join("ai");
        write(&lm.join("u/Q/a.gguf"), b"aaaa");
        write(&ai.join("u/Q/a.gguf"), b"aaaa"); // same model, second copy
        write(&lm.join("u/Q/b.gguf"), b"bbbb");
        write(&lib.join("u/Q/b.gguf"), b"different");
        write(&lm.join("u/Q/c.gguf"), b"cccc");
        std::fs::create_dir_all(lib.join("u/Q")).unwrap();
        std::fs::hard_link(lm.join("u/Q/c.gguf"), lib.join("u/Q/c.gguf")).unwrap();
        write(&lib.join("x/y/own.gguf"), b"own");
        let files = vec![
            lf(&lm.join("u/Q/a.gguf"), &lm, Some("u/Q")),
            lf(&ai.join("u/Q/a.gguf"), &ai, Some("u/Q")),
            lf(&lm.join("u/Q/b.gguf"), &lm, Some("u/Q")),
            lf(&lm.join("u/Q/c.gguf"), &lm, Some("u/Q")),
            lf(&lib.join("x/y/own.gguf"), &lib, Some("x/y")),
        ];
        let p = plan(&files, &lib, is_same_file, |_, _| true);
        let status = |path: &Path| p.iter().find(|c| c.path == path.display().to_string()).unwrap().status;
        assert_eq!(p.len(), 4, "library files are left out");
        assert_eq!(status(&ai.join("u/Q/a.gguf")), AdoptStatus::Ready, "sorted by root: ai first");
        assert_eq!(status(&lm.join("u/Q/a.gguf")), AdoptStatus::Duplicate);
        assert_eq!(status(&lm.join("u/Q/b.gguf")), AdoptStatus::Conflict);
        assert_eq!(status(&lm.join("u/Q/c.gguf")), AdoptStatus::InLibrary);
        let other = plan(&files[..1], &lib, is_same_file, |_, _| false);
        assert_eq!(other[0].status, AdoptStatus::OtherDrive);
    }

    #[test]
    fn link_mode_adds_a_verified_link_and_changes_nothing_else() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("lm/u/Q/a.gguf");
        write(&src, b"model bytes");
        let target = d.path().join("lib/u/Q/a.gguf");
        let o = adopt(&src, &target, AdoptMode::Link, false).unwrap();
        assert!(o.verified);
        assert!(is_same_file(&src, &target));
        assert_eq!(std::fs::read(&src).unwrap(), b"model bytes");
        // Idempotent.
        assert!(adopt(&src, &target, AdoptMode::Link, false).unwrap().verified);
    }

    #[test]
    fn move_and_link_back_needs_confirmation_and_keeps_the_old_path_working() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("lm/u/Q/a.gguf");
        write(&src, b"model bytes");
        let target = d.path().join("lib/u/Q/a.gguf");
        assert!(adopt(&src, &target, AdoptMode::MoveAndLinkBack, false).is_err());
        assert!(!target.exists(), "nothing moved without confirmation");
        let o = adopt(&src, &target, AdoptMode::MoveAndLinkBack, true).unwrap();
        assert!(o.verified);
        assert!(is_same_file(&src, &target));
        assert_eq!(std::fs::read(&src).unwrap(), b"model bytes");
    }

    #[test]
    fn never_overwrites_a_different_file() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("a.gguf");
        let target = d.path().join("lib/a.gguf");
        write(&src, b"one");
        write(&target, b"two");
        for mode in [AdoptMode::Link, AdoptMode::MoveAndLinkBack] {
            assert!(adopt(&src, &target, mode, true).is_err());
        }
        assert_eq!(std::fs::read(&src).unwrap(), b"one");
        assert_eq!(std::fs::read(&target).unwrap(), b"two");
        assert!(adopt(&d.path().join("missing.gguf"), &target, AdoptMode::Link, false).is_err());
    }

    #[test]
    fn hash_cache_hashes_once_and_notices_changes() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("m.gguf");
        write(&f, b"abc");
        let mut c = HashCache::default();
        let h = c.hash(&f).unwrap();
        assert_eq!(h, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(c.lookup(&f).as_deref(), Some(h.as_str()));
        let path = d.path().join("hashes.json");
        c.save(&path).unwrap();
        assert_eq!(HashCache::load(&path), c);
        write(&f, b"abcd");
        assert_eq!(c.lookup(&f), None, "size changed");
        assert_ne!(c.hash(&f).unwrap(), h);
    }

    #[test]
    fn same_drive_for_one_temp_folder() {
        let d = tempfile::tempdir().unwrap();
        write(&d.path().join("a"), b"1");
        assert!(same_drive(&d.path().join("a"), d.path()));
        assert!(!same_drive(&d.path().join("missing"), d.path()));
    }
}
