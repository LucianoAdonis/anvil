//! Several versions of one engine side by side, for the engines that are not llama.cpp (which
//! has its own builds, [`super::builds`]): KoboldCpp, llamafile, llama-swap and Strata.
//!
//! Layout under the Anvil engines folder:
//! ```text
//! engines/koboldcpp/<tag>/koboldcpp(.exe)   one folder per version Anvil downloaded
//! engines/koboldcpp/koboldcpp(.exe)         the single copy Anvil kept up to 0.7 (VERSION names it)
//! engines/koboldcpp/ACTIVE                  the version Anvil starts: a folder name above, `.` for
//!                                           the single copy, the absolute path of a version kept
//!                                           elsewhere, or `system` for the copy on PATH
//! engines/koboldcpp/FOLDERS                 folders the user added, one absolute path per line
//! ```
//! Strata's own installer already keeps every version in `<Strata data>/terminal/<version>` and
//! points `current` at the newest. Anvil lists those and can start an older one, but it never
//! changes `current`, so `strata` in a terminal is not affected, and never deletes them.
//! With no `ACTIVE` file everything works as it did before: the copy on PATH, then Anvil's own.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::install::Os;
use super::release_install::{self, exe_name};
use super::{builds, versions, EngineKind};
use crate::{Error, Result};

/// The copy on PATH or in the engine's usual folder.
pub const SYSTEM: &str = "system";
/// The single copy Anvil kept before versions were side by side.
const SINGLE: &str = ".";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EngineVersion {
    pub kind: EngineKind,
    /// What `ACTIVE` holds for it.
    pub id: String,
    /// `v1.125.1`, `0.2.39`; a folder name when it says no version.
    pub version: String,
    pub dir: String,
    /// The executable.
    pub path: String,
    /// Anvil starts this one.
    pub in_use: bool,
    /// Downloaded by Anvil, so it can be removed from Anvil.
    pub managed: bool,
}

/// The folder an engine keeps its versions in under the engines folder, and its executable.
fn layout(kind: EngineKind) -> Option<(&'static str, &'static str)> {
    if kind == EngineKind::Strata {
        return Some(("strata", "strata"));
    }
    release_install::release_source(kind).map(|s| (s.folder, s.exe))
}

/// Whether this module keeps versions of `kind`.
pub fn keeps(kind: EngineKind) -> bool {
    layout(kind).is_some()
}

fn root(engines_dir: &Path, kind: EngineKind) -> Result<PathBuf> {
    layout(kind)
        .map(|(folder, _)| engines_dir.join(folder))
        .ok_or_else(|| Error::Invalid(format!("Anvil does not keep several versions of {}", kind.display_name())))
}

/// The executable in `dir` or `dir/bin` (Strata's launcher is `bin/strata`, `.cmd` on Windows).
fn exe_in(dir: &Path, exe: &str, os: Os) -> Option<PathBuf> {
    let names: Vec<String> = if os == Os::Windows { ["exe", "cmd", "bat"].iter().map(|e| format!("{exe}.{e}")).collect() } else { vec![exe.to_string()] };
    [dir.to_path_buf(), dir.join("bin")].iter().flat_map(|d| names.iter().map(move |n| d.join(n))).find(|p| p.is_file())
}

fn read_line(path: &Path) -> Option<String> {
    std::fs::read_to_string(path).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Write through a temporary file, so a crash never leaves half an `ACTIVE`.
fn write_file(path: &Path, text: &str) -> Result<()> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn active_id(engines_dir: &Path, kind: EngineKind) -> Option<String> {
    read_line(&root(engines_dir, kind).ok()?.join("ACTIVE"))
}

fn folders(engines_dir: &Path, kind: EngineKind) -> Vec<PathBuf> {
    root(engines_dir, kind)
        .ok()
        .and_then(|r| std::fs::read_to_string(r.join("FOLDERS")).ok())
        .map(|t| t.lines().map(str::trim).filter(|l| !l.is_empty()).map(PathBuf::from).collect())
        .unwrap_or_default()
}

/// The version a folder is named after: `0.2.35`, `v1.125.1`, `strata-0.2.39-windows-x64`
/// (`0.2.39`). Looks at the folder, then at the ones above it; the folder's own name when none
/// of the nearest three has one.
fn version_of(dir: &Path) -> String {
    let named = |name: &str| {
        name.split(['-', '_', ' ']).find(|w| w.contains('.') && versions::version_key(w).is_some_and(|k| k.len() > 1)).map(str::to_string)
    };
    let names: Vec<String> = dir.ancestors().take(3).filter_map(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).collect();
    names.iter().find_map(|n| named(n)).or_else(|| names.first().cloned()).unwrap_or_else(|| dir.display().to_string())
}

/// Folders under `dir` (itself included, three levels down) that hold the executable.
fn find_versions(dir: &Path, exe: &str, os: Os, depth: usize, out: &mut Vec<PathBuf>) {
    if exe_in(dir, exe, os).is_some() {
        out.push(dir.to_path_buf());
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        // Links are skipped: Strata's `current` points at a version already listed.
        if e.file_type().is_ok_and(|t| t.is_dir()) && !unfinished(&e.file_name().to_string_lossy()) && e.file_name() != "current" {
            find_versions(&e.path(), exe, os, depth - 1, out);
        }
    }
}

fn unfinished(name: &str) -> bool {
    [".staging", ".incoming", ".moved", ".inner"].iter().any(|s| name.ends_with(s))
}

/// Where Strata's installer keeps its versions: `STRATA_DATA_DIR`, else `%LOCALAPPDATA%\Strata`
/// on Windows and `$XDG_DATA_HOME/strata` (`~/.local/share/strata`) elsewhere, macOS included
/// (install.ps1 and install.sh, read 2026-12-23).
pub fn strata_terminal_dir() -> Option<PathBuf> {
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let data = env("STRATA_DATA_DIR").or_else(|| {
        if cfg!(windows) {
            dirs::data_local_dir().map(|d| d.join("Strata"))
        } else {
            env("XDG_DATA_HOME").or_else(|| dirs::home_dir().map(|h| h.join(".local").join("share"))).map(|d| d.join("strata"))
        }
    })?;
    Some(data.join("terminal"))
}

/// Where a list looks beyond Anvil's own folder.
#[derive(Clone, Debug, Default)]
pub struct Elsewhere {
    /// The copy Anvil starts when none is chosen (PATH or the usual folder).
    pub system: Option<PathBuf>,
    /// A folder the engine's own installer keeps versions in (Strata's `terminal`).
    pub own: Option<PathBuf>,
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// The version folder Strata's `current` stands for: a link, or (on a drive without links) a
/// small launcher with the folder in `current.txt`.
fn strata_current(own: &Path) -> Option<PathBuf> {
    let current = own.join("current");
    read_line(&current.join("current.txt")).map(PathBuf::from).or_else(|| std::fs::canonicalize(&current).ok())
}

/// Every version of `kind` on this machine, newest first.
pub fn list(engines_dir: &Path, kind: EngineKind, os: Os, elsewhere: &Elsewhere) -> Vec<EngineVersion> {
    let (Some((_, exe)), Ok(root)) = (layout(kind), root(engines_dir, kind)) else { return vec![] };
    let mut out: Vec<EngineVersion> = Vec::new();
    let mut add = |id: String, version: String, dir: &Path, path: PathBuf, managed: bool| {
        if !out.iter().any(|v| v.id == id || same_file(Path::new(&v.path), &path)) {
            out.push(EngineVersion { kind, id, version, dir: dir.display().to_string(), path: path.display().to_string(), in_use: false, managed });
        }
    };
    if kind != EngineKind::Strata {
        for e in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if unfinished(&name) || !e.path().is_dir() {
                continue;
            }
            if let Some(p) = exe_in(&e.path(), exe, os) {
                add(name.clone(), name, &e.path(), p, true);
            }
        }
        let single = root.join(exe_name(exe, os));
        if single.is_file() {
            add(SINGLE.into(), read_line(&root.join("VERSION")).unwrap_or_else(|| "unknown".into()), &root, single, true);
        }
    }
    let mut found = Vec::new();
    for dir in elsewhere.own.iter().chain(folders(engines_dir, kind).iter()) {
        find_versions(dir, exe, os, 3, &mut found);
    }
    for dir in found {
        if let Some(p) = exe_in(&dir, exe, os) {
            add(dir.display().to_string(), version_of(&dir), &dir, p, false);
        }
    }
    // The copy that starts when nothing is chosen: one of the above, or a row of its own.
    let mut default = None;
    if let Some(sys) = elsewhere.system.as_deref() {
        let current = elsewhere.own.as_deref().filter(|own| sys.starts_with(own.join("current")) || std::fs::canonicalize(sys).is_ok_and(|c| std::fs::canonicalize(own).is_ok_and(|o| c.starts_with(o))));
        let hit = out.iter().find(|v| same_file(Path::new(&v.path), sys) || current.and_then(strata_current).is_some_and(|c| same_file(&c, Path::new(&v.dir))));
        default = Some(match hit {
            Some(v) => v.id.clone(),
            None => {
                let dir = sys.parent().unwrap_or(sys);
                out.push(EngineVersion { kind, id: SYSTEM.into(), version: String::new(), dir: dir.display().to_string(), path: sys.display().to_string(), in_use: false, managed: false });
                SYSTEM.into()
            }
        });
    }
    out.sort_by(|a, b| versions::version_key(&b.version).cmp(&versions::version_key(&a.version)).then_with(|| a.id.cmp(&b.id)));
    let active = active_id(engines_dir, kind).filter(|a| out.iter().any(|v| v.id == *a)).or(default).or_else(|| out.first().map(|v| v.id.clone()));
    for v in out.iter_mut() {
        v.in_use = active.as_deref() == Some(v.id.as_str());
    }
    out
}

/// The executable of the version the user chose, when one is chosen and still there. `None`
/// means "as before": PATH, then the usual folders.
pub fn chosen(engines_dir: &Path, kind: EngineKind, os: Os) -> Option<PathBuf> {
    let (_, exe) = layout(kind)?;
    let id = active_id(engines_dir, kind)?;
    let root = root(engines_dir, kind).ok()?;
    match id.as_str() {
        SYSTEM => None,
        SINGLE => Some(root.join(exe_name(exe, os))).filter(|p| p.is_file()),
        _ => exe_in(&if Path::new(&id).is_absolute() { PathBuf::from(&id) } else { root.join(&id) }, exe, os),
    }
}

/// The newest version Anvil downloaded or finds in the folders the user added, for when none is
/// chosen and nothing is on PATH.
pub fn newest(engines_dir: &Path, kind: EngineKind, os: Os) -> Option<PathBuf> {
    list(engines_dir, kind, os, &Elsewhere::default()).into_iter().next().map(|v| PathBuf::from(v.path))
}

/// The user picked an older version while a newer one is on disk: "update available" would only
/// nag about a choice they made.
pub fn held(versions: &[EngineVersion]) -> bool {
    let key = |v: &EngineVersion| versions::version_key(&v.version);
    versions.iter().find(|v| v.in_use).and_then(key).is_some_and(|used| versions.iter().filter_map(key).any(|k| k > used))
}

/// Start this version from now on.
pub fn set_active(engines_dir: &Path, kind: EngineKind, os: Os, elsewhere: &Elsewhere, id: &str) -> Result<EngineVersion> {
    let v = list(engines_dir, kind, os, elsewhere)
        .into_iter()
        .find(|v| v.id == id)
        .ok_or_else(|| Error::Invalid(format!("no {} version '{id}'", kind.display_name())))?;
    write_file(&root(engines_dir, kind)?.join("ACTIVE"), id)?;
    Ok(EngineVersion { in_use: true, ..v })
}

/// Forget the choice and follow the engine's own default (after Strata's installer ran).
pub fn clear_active(engines_dir: &Path, kind: EngineKind) -> Result<()> {
    match std::fs::remove_file(root(engines_dir, kind)?.join("ACTIVE")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Delete a version Anvil downloaded. Refuses the one in use and copies Anvil did not download.
pub fn remove(engines_dir: &Path, kind: EngineKind, os: Os, elsewhere: &Elsewhere, id: &str) -> Result<()> {
    let v = list(engines_dir, kind, os, elsewhere)
        .into_iter()
        .find(|v| v.id == id && v.managed)
        .ok_or_else(|| Error::Invalid(format!("Anvil did not download a {} version '{id}'", kind.display_name())))?;
    if v.in_use {
        return Err(Error::Invalid("switch to another version before removing the one in use".into()));
    }
    if v.id == SINGLE {
        std::fs::remove_file(&v.path)?;
        let _ = std::fs::remove_file(root(engines_dir, kind)?.join("VERSION"));
    } else {
        std::fs::remove_dir_all(&v.dir)?;
    }
    Ok(())
}

/// List the versions in a folder the user keeps themselves (one version, or one per subfolder).
/// Returns how many it holds.
pub fn add_folder(engines_dir: &Path, kind: EngineKind, os: Os, folder: &str) -> Result<usize> {
    let (_, exe) = layout(kind).ok_or_else(|| Error::Invalid(format!("Anvil does not keep several versions of {}", kind.display_name())))?;
    let dir = PathBuf::from(folder.trim());
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(Error::Invalid(format!("'{}' is not a folder on this computer; use its full path", folder.trim())));
    }
    let mut found = Vec::new();
    find_versions(&dir, exe, os, 3, &mut found);
    if found.is_empty() {
        return Err(Error::Invalid(format!("no {} in {} or the folders inside it", kind.display_name(), dir.display())));
    }
    let mut all = folders(engines_dir, kind);
    if !all.contains(&dir) {
        all.push(dir);
        let text: Vec<String> = all.iter().map(|p| p.display().to_string()).collect();
        write_file(&root(engines_dir, kind)?.join("FOLDERS"), &text.join("\n"))?;
    }
    Ok(found.len())
}

/// Where a version Anvil downloads goes: `(staging, final)` folders.
pub fn install_dirs(engines_dir: &Path, kind: EngineKind, tag: &str) -> Result<(PathBuf, PathBuf)> {
    builds::check_tag(tag)?;
    let root = root(engines_dir, kind)?;
    Ok((root.join(format!("{tag}.staging")), root.join(tag)))
}

/// Whether Anvil already has this version on disk.
pub fn has(engines_dir: &Path, kind: EngineKind, os: Os, tag: &str) -> bool {
    layout(kind).is_some_and(|(_, exe)| install_dirs(engines_dir, kind, tag).is_ok_and(|(_, dir)| exe_in(&dir, exe, os).is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const K: EngineKind = EngineKind::KoboldCpp;
    const S: EngineKind = EngineKind::Strata;
    const L: Os = Os::Linux;

    fn touch(p: &Path) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"exe").unwrap();
    }

    fn ids(v: &[EngineVersion]) -> Vec<(&str, bool)> {
        v.iter().map(|v| (v.version.as_str(), v.in_use)).collect()
    }

    #[test]
    fn lists_switches_and_removes() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path();
        for t in ["v1.99", "v1.125.1"] {
            touch(&e.join("koboldcpp").join(t).join("koboldcpp"));
        }
        touch(&e.join("koboldcpp/v2.0.staging/koboldcpp"));
        let none = Elsewhere::default();
        assert_eq!(ids(&list(e, K, L, &none)), vec![("v1.125.1", true), ("v1.99", false)], "newest first, by number");
        assert_eq!(chosen(e, K, L), None, "nothing chosen yet");

        set_active(e, K, L, &none, "v1.99").unwrap();
        let l = list(e, K, L, &none);
        assert_eq!(ids(&l), vec![("v1.125.1", false), ("v1.99", true)]);
        assert!(held(&l), "an older version chosen on purpose");
        assert_eq!(chosen(e, K, L), Some(e.join("koboldcpp/v1.99/koboldcpp")));
        assert!(remove(e, K, L, &none, "v1.99").is_err(), "in use");
        remove(e, K, L, &none, "v1.125.1").unwrap();
        assert!(!e.join("koboldcpp/v1.125.1").exists());
        assert!(!held(&list(e, K, L, &none)));
        assert!(set_active(e, K, L, &none, "v9").is_err());
    }

    #[test]
    fn the_single_copy_from_before_stays_usable() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path();
        touch(&e.join("koboldcpp/koboldcpp"));
        std::fs::write(e.join("koboldcpp/VERSION"), "v1.120\n").unwrap();
        touch(&e.join("koboldcpp/v1.125.1/koboldcpp"));
        let here = Elsewhere { system: Some(e.join("koboldcpp/koboldcpp")), own: None };
        assert_eq!(ids(&list(e, K, L, &here)), vec![("v1.125.1", false), ("v1.120", true)], "a download does not switch by itself");
        set_active(e, K, L, &here, "v1.125.1").unwrap();
        remove(e, K, L, &here, ".").unwrap();
        assert!(!e.join("koboldcpp/koboldcpp").exists() && !e.join("koboldcpp/VERSION").exists());
        assert!(e.join("koboldcpp/v1.125.1/koboldcpp").is_file(), "only the single copy went");
    }

    #[test]
    fn a_copy_on_path_is_listed_and_can_be_chosen_back() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path().join("engines");
        let sys = d.path().join("usr/bin/koboldcpp");
        touch(&sys);
        touch(&e.join("koboldcpp/v1/koboldcpp"));
        let here = Elsewhere { system: Some(sys), own: None };
        let l = list(&e, K, L, &here);
        assert_eq!(l.iter().find(|v| v.in_use).unwrap().id, SYSTEM);
        set_active(&e, K, L, &here, "v1").unwrap();
        assert!(chosen(&e, K, L).is_some());
        set_active(&e, K, L, &here, SYSTEM).unwrap();
        assert_eq!(chosen(&e, K, L), None);
        assert!(remove(&e, K, L, &here, SYSTEM).is_err(), "never deletes what it did not download");
    }

    #[cfg(unix)]
    #[test]
    fn strata_versions_come_from_its_own_folder() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path().join("engines");
        let own = d.path().join("strata/terminal");
        for t in ["0.2.35", "0.2.39", "0.2.40.incoming"] {
            touch(&own.join(t).join("bin/strata"));
        }
        std::os::unix::fs::symlink(own.join("0.2.39"), own.join("current")).unwrap();
        let here = Elsewhere { system: Some(own.join("current/bin/strata")), own: Some(own.clone()) };
        let l = list(&e, S, L, &here);
        assert_eq!(ids(&l), vec![("0.2.39", true), ("0.2.35", false)]);
        assert!(l.iter().all(|v| !v.managed));

        let old = own.join("0.2.35").display().to_string();
        set_active(&e, S, L, &here, &old).unwrap();
        assert_eq!(chosen(&e, S, L), Some(own.join("0.2.35/bin/strata")));
        assert_eq!(std::fs::read_link(own.join("current")).unwrap(), own.join("0.2.39"), "Strata's own link is left alone");
        assert!(remove(&e, S, L, &here, &old).is_err());
        clear_active(&e, S).unwrap();
        clear_active(&e, S).unwrap();
        assert_eq!(chosen(&e, S, L), None);
    }

    #[test]
    fn strata_launcher_on_a_drive_without_links() {
        let d = tempfile::tempdir().unwrap();
        let own = d.path().join("terminal");
        for t in ["0.2.35", "0.2.39"] {
            touch(&own.join(t).join("bin/strata.cmd"));
        }
        touch(&own.join("current/bin/strata.cmd"));
        std::fs::write(own.join("current/current.txt"), own.join("0.2.35").display().to_string()).unwrap();
        let here = Elsewhere { system: Some(own.join("current/bin/strata.cmd")), own: Some(own) };
        assert_eq!(ids(&list(&d.path().join("engines"), S, Os::Windows, &here)), vec![("0.2.39", false), ("0.2.35", true)]);
    }

    #[test]
    fn a_folder_of_versions_can_be_added() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path().join("engines");
        let mine = d.path().join("ai/strata");
        touch(&mine.join("0.2.35/bin/strata"));
        touch(&mine.join("0.2.39/strata-terminal/bin/strata"));
        assert_eq!(add_folder(&e, S, L, &mine.display().to_string()).unwrap(), 2);
        assert_eq!(add_folder(&e, S, L, &mine.display().to_string()).unwrap(), 2, "adding it twice keeps one entry");
        assert_eq!(folders(&e, S).len(), 1);
        assert_eq!(list(&e, S, L, &Elsewhere::default()).iter().map(|v| v.version.as_str()).collect::<Vec<_>>(), vec!["0.2.39", "0.2.35"]);
        assert_eq!(newest(&e, S, L), Some(mine.join("0.2.39/strata-terminal/bin/strata")), "an added folder counts as installed");
        assert!(add_folder(&e, S, L, "relative").is_err());
        assert!(add_folder(&e, K, L, &mine.display().to_string()).is_err(), "no KoboldCpp there");
    }

    #[test]
    fn versions_from_folder_names() {
        assert_eq!(version_of(Path::new("/x/strata-0.2.39-windows-x64")), "0.2.39");
        assert_eq!(version_of(Path::new("/x/v1.125.1")), "v1.125.1");
        assert_eq!(version_of(Path::new("/x/mine")), "mine");
    }

    #[test]
    fn tags_cannot_leave_the_folder() {
        let e = Path::new("/e");
        assert!(install_dirs(e, K, "../x").is_err());
        assert!(install_dirs(e, K, "ACTIVE").is_err());
        assert_eq!(install_dirs(e, K, "v1").unwrap().1, e.join("koboldcpp").join("v1"));
        assert!(install_dirs(e, EngineKind::Ollama, "v1").is_err());
    }
}
