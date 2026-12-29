//! Side-by-side llama.cpp builds with one-click rollback.
//!
//! Layout under the Anvil engines folder:
//! ```text
//! engines/llamacpp/<tag>/llama-server(.exe)   one folder per installed build (ANVIL_VERSION inside)
//! engines/llamacpp/ACTIVE                     the build in use: a folder name above, or the
//!                                             absolute path of an external build
//! engines/llamacpp/current/                   a build installed by Anvil 0.3 (still listed)
//! ```
//! Updating installs the new build next to the old ones and switches `ACTIVE`; nothing is
//! deleted unless the user removes a build. External builds come from the folders the user adds
//! in Settings (`llamacpp_build_folders`): a folder with `llama-server` in it (or in `bin/` or
//! `build/bin/`, as a source build leaves it), or a folder that keeps one build per subfolder.
//! They are listed and can be made active, but Anvil never removes or changes them.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LlamaCppBuild {
    /// What `ACTIVE` holds for it: the folder name for a managed build, the absolute folder path
    /// for an external one.
    pub id: String,
    /// Release tag (`b11541`): `ANVIL_VERSION` when present, else the folder name.
    pub tag: String,
    pub dir: String,
    /// `llama-server` inside it.
    pub server: String,
    pub active: bool,
    /// Installed by Anvil (can be removed from Anvil); false for external builds.
    pub managed: bool,
}

/// The user's llama.cpp build folders (Settings). The app sets them at start-up and whenever
/// Settings are saved, the CLI after it opens the store; everything that looks for the active
/// build reads them from here.
static BUILD_FOLDERS: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

/// Replace the build folders with the ones in Settings (blank lines ignored).
pub fn set_build_folders(folders: &[String]) {
    let v: Vec<PathBuf> = folders.iter().map(|f| f.trim()).filter(|f| !f.is_empty()).map(PathBuf::from).collect();
    *BUILD_FOLDERS.write().unwrap_or_else(|e| e.into_inner()) = v;
}

/// The build folders from Settings that exist on this machine.
pub fn build_folders() -> Vec<PathBuf> {
    BUILD_FOLDERS.read().unwrap_or_else(|e| e.into_inner()).iter().filter(|p| p.is_dir()).cloned().collect()
}

pub fn llamacpp_dir(engines_dir: &Path) -> PathBuf {
    engines_dir.join("llamacpp")
}

fn server_name() -> &'static str {
    if cfg!(windows) { "llama-server.exe" } else { "llama-server" }
}

/// `llama-server` in `dir`, or in its only subfolder (some zips extract into `build/bin`).
pub fn find_server(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join(server_name());
    if direct.is_file() {
        return Some(direct);
    }
    for sub in ["bin", "build/bin"] {
        let p = dir.join(sub).join(server_name());
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// Numeric build of a tag (`b11541` -> 11541) for sorting; other names sort first. Release
/// folders unpacked as they come (`llama-b11541-bin-win-cuda-x64`) count too.
pub fn build_number(tag: &str) -> Option<u64> {
    let digits = |n: &str| n.split(['-', '.', '_']).next().filter(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit())).and_then(|d| d.parse().ok());
    if let Some(n) = tag.strip_prefix('b').and_then(digits) {
        return Some(n);
    }
    tag.match_indices("-b").find_map(|(i, _)| digits(&tag[i + 2..]))
}

/// What to call an external build: its `ANVIL_VERSION`, else its folder name, skipping the
/// `bin` and `build` folders a source build ends in (`~/src/llama.cpp/build/bin` is "llama.cpp").
fn external_tag(dir: &Path) -> String {
    if let Ok(t) = std::fs::read_to_string(dir.join("ANVIL_VERSION")) {
        let t = t.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let mut d = dir;
    loop {
        let name = d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        match d.parent() {
            Some(parent) if name == "bin" || name == "build" => d = parent,
            _ => return if name.is_empty() { dir.display().to_string() } else { name },
        }
    }
}

fn active_id(engines_dir: &Path) -> Option<String> {
    std::fs::read_to_string(llamacpp_dir(engines_dir).join("ACTIVE"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// Every build: managed ones under `engines/llamacpp`, plus each external folder: the folder
/// itself when it holds `llama-server` (directly, in `bin/` or in `build/bin/`), else its version
/// subfolders (a `current` link there is skipped and marks the build it points to as active when
/// Anvil has no `ACTIVE` of its own). Sorted newest first by build number.
pub fn list_builds(engines_dir: &Path, external_roots: &[PathBuf]) -> Vec<LlamaCppBuild> {
    let root = llamacpp_dir(engines_dir);
    let active = active_id(engines_dir);
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&root) {
        for e in entries.flatten() {
            let dir = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if !dir.is_dir() || name.ends_with(".staging") {
                continue;
            }
            let Some(server) = find_server(&dir) else { continue };
            let tag = std::fs::read_to_string(dir.join("ANVIL_VERSION")).map(|t| t.trim().to_string()).unwrap_or_else(|_| name.clone());
            out.push(LlamaCppBuild {
                active: active.as_deref() == Some(name.as_str()),
                id: name,
                tag,
                dir: dir.display().to_string(),
                server: server.display().to_string(),
                managed: true,
            });
        }
    }
    for ext in external_roots {
        // A build folder of its own (a source build, one unpacked release): listed as one build.
        if let Some(server) = find_server(ext) {
            let id = ext.display().to_string();
            if out.iter().any(|b| b.id == id) {
                continue;
            }
            let is_active = active.as_deref() == Some(id.as_str());
            out.push(LlamaCppBuild { active: is_active, tag: external_tag(ext), id: id.clone(), dir: id, server: server.display().to_string(), managed: false });
            continue;
        }
        let current = ext.join("current");
        let Ok(entries) = std::fs::read_dir(ext) else { continue };
        for e in entries.flatten() {
            let dir = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name == "current" || !dir.is_dir() {
                continue;
            }
            let Some(server) = find_server(&dir) else { continue };
            let id = dir.display().to_string();
            if out.iter().any(|b| b.id == id) {
                continue;
            }
            let is_active = match &active {
                Some(a) => *a == id,
                None => out.iter().all(|b| !b.managed) && same_dir(&current, &dir),
            };
            out.push(LlamaCppBuild { active: is_active, tag: name, id, dir: dir.display().to_string(), server: server.display().to_string(), managed: false });
        }
    }
    // With no ACTIVE file, a lone managed build (an Anvil 0.3 `current`) is the active one.
    if active.is_none() && !out.iter().any(|b| b.active) {
        if let Some(b) = out.iter_mut().find(|b| b.managed) {
            b.active = true;
        }
    }
    out.sort_by(|a, b| build_number(&b.tag).cmp(&build_number(&a.tag)).then_with(|| a.id.cmp(&b.id)));
    out
}

/// `llama-server` of the active build, if any.
pub fn active_server(engines_dir: &Path, external_roots: &[PathBuf]) -> Option<PathBuf> {
    list_builds(engines_dir, external_roots).into_iter().find(|b| b.active).map(|b| PathBuf::from(b.server))
}

/// `llama-server` of the newest build, for when none was picked and none is on `PATH`: a folder
/// added in Settings is enough to start.
pub fn newest_server(engines_dir: &Path, external_roots: &[PathBuf]) -> Option<PathBuf> {
    list_builds(engines_dir, external_roots).into_iter().next().map(|b| PathBuf::from(b.server))
}

/// Make a listed build the active one (one click rollback or roll forward).
pub fn set_active(engines_dir: &Path, external_roots: &[PathBuf], id: &str) -> Result<LlamaCppBuild> {
    let build = list_builds(engines_dir, external_roots)
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| Error::Invalid(format!("no llama.cpp build '{id}'")))?;
    write_active(engines_dir, id)?;
    Ok(LlamaCppBuild { active: true, ..build })
}

/// Where a new build with `tag` is unpacked before `finish_install` moves it into place.
pub fn staging_dir(engines_dir: &Path, tag: &str) -> Result<PathBuf> {
    check_tag(tag)?;
    Ok(llamacpp_dir(engines_dir).join(format!("{tag}.staging")))
}

pub(crate) fn check_tag(tag: &str) -> Result<()> {
    if tag.is_empty() || ["current", "ACTIVE", "FOLDERS", "VERSION", "system"].contains(&tag) || tag.contains(['/', '\\', ':']) || tag.contains("..") || tag.starts_with('.') {
        return Err(Error::Invalid(format!("invalid version tag '{tag}'")));
    }
    Ok(())
}

/// Move a finished staging folder to `engines/llamacpp/<tag>`, record the tag and make it
/// active. The previous builds stay where they are. [`keep_install`] does the same without
/// switching to it. Reinstalling a tag that exists replaces
/// that one folder only (never the active build of another tag).
pub fn finish_install(engines_dir: &Path, staging: &Path, tag: &str) -> Result<LlamaCppBuild> {
    place(engines_dir, staging, tag)?;
    set_active(engines_dir, &[], tag)
}

/// Move a finished staging folder into place and keep starting what Anvil starts now: the build
/// in use, or the llama.cpp on PATH (`on_path`). With neither, the new build is the one to use.
pub fn keep_install(engines_dir: &Path, external_roots: &[PathBuf], on_path: bool, staging: &Path, tag: &str) -> Result<LlamaCppBuild> {
    let before = list_builds(engines_dir, external_roots).into_iter().find(|b| b.active).map(|b| b.id);
    place(engines_dir, staging, tag)?;
    match before {
        Some(id) => {
            set_active(engines_dir, external_roots, &id)?;
        }
        None if on_path => use_path(engines_dir)?,
        None => {
            set_active(engines_dir, &[], tag)?;
        }
    }
    list_builds(engines_dir, external_roots).into_iter().find(|b| b.id == tag).ok_or_else(|| Error::Other(format!("llama.cpp {tag} is not where it was installed")))
}

/// Start the llama.cpp on PATH instead of a build Anvil lists.
pub fn use_path(engines_dir: &Path) -> Result<()> {
    write_active(engines_dir, super::kept::SYSTEM)
}

fn write_active(engines_dir: &Path, id: &str) -> Result<()> {
    let root = llamacpp_dir(engines_dir);
    std::fs::create_dir_all(&root)?;
    let tmp = root.join("ACTIVE.tmp");
    std::fs::write(&tmp, id)?;
    std::fs::rename(&tmp, root.join("ACTIVE"))?;
    Ok(())
}

fn place(engines_dir: &Path, staging: &Path, tag: &str) -> Result<()> {
    check_tag(tag)?;
    if find_server(staging).is_none() {
        return Err(Error::Other(format!("the {tag} download has no {}", server_name())));
    }
    std::fs::write(staging.join("ANVIL_VERSION"), tag)?;
    let target = llamacpp_dir(engines_dir).join(tag);
    if target.exists() {
        let old = llamacpp_dir(engines_dir).join(format!("{tag}.replaced"));
        let _ = std::fs::remove_dir_all(&old);
        std::fs::rename(&target, &old)?;
        if let Err(e) = std::fs::rename(staging, &target) {
            std::fs::rename(&old, &target)?;
            return Err(e.into());
        }
        let _ = std::fs::remove_dir_all(&old);
    } else {
        std::fs::rename(staging, &target)?;
    }
    Ok(())
}

/// Remove a managed build. Refuses the active build and external builds.
pub fn remove_build(engines_dir: &Path, id: &str) -> Result<()> {
    let build = list_builds(engines_dir, &[])
        .into_iter()
        .find(|b| b.id == id && b.managed)
        .ok_or_else(|| Error::Invalid(format!("no Anvil-installed llama.cpp build '{id}'")))?;
    if build.active {
        return Err(Error::Invalid("switch to another build before removing the active one".into()));
    }
    std::fs::remove_dir_all(build.dir)?;
    Ok(())
}

/// Move a managed build to `dest_parent/<id>` (another drive, to free space). It then counts as
/// an external build: the caller adds `dest_parent` to the build folders. When it was the active
/// build, `ACTIVE` follows it to the new place. Returns the new folder.
pub fn move_build(engines_dir: &Path, id: &str, dest_parent: &Path, cancel: &std::sync::atomic::AtomicBool) -> Result<PathBuf> {
    let build = list_builds(engines_dir, &[])
        .into_iter()
        .find(|b| b.id == id && b.managed)
        .ok_or_else(|| Error::Invalid(format!("no Anvil-installed llama.cpp build '{id}'")))?;
    if !dest_parent.is_absolute() {
        return Err(Error::Invalid("pick a full folder path to move the build to".into()));
    }
    let target = dest_parent.join(&build.id);
    crate::library::relocate::move_dir(Path::new(&build.dir), &target, cancel)?;
    if build.active {
        write_active(engines_dir, &target.display().to_string())?;
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_build(dir: &Path, tag: Option<&str>) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(server_name()), b"exe").unwrap();
        if let Some(t) = tag {
            std::fs::write(dir.join("ANVIL_VERSION"), t).unwrap();
        }
    }

    #[test]
    fn installs_side_by_side_and_rolls_back() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        for tag in ["b100", "b200"] {
            let s = staging_dir(engines, tag).unwrap();
            fake_build(&s, None);
            let b = finish_install(engines, &s, tag).unwrap();
            assert!(b.active);
        }
        let builds = list_builds(engines, &[]);
        assert_eq!(builds.iter().map(|b| b.tag.as_str()).collect::<Vec<_>>(), vec!["b200", "b100"]);
        assert!(builds[0].active && !builds[1].active);
        assert!(active_server(engines, &[]).unwrap().starts_with(engines.join("llamacpp").join("b200")));

        // Roll back with one call; the newer build stays on disk.
        set_active(engines, &[], "b100").unwrap();
        assert!(active_server(engines, &[]).unwrap().starts_with(engines.join("llamacpp").join("b100")));
        assert!(engines.join("llamacpp").join("b200").join(server_name()).is_file());
        assert!(set_active(engines, &[], "b999").is_err());
    }

    #[test]
    fn a_kept_build_does_not_take_over() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        let stage = |tag: &str| {
            let s = staging_dir(engines, tag).unwrap();
            fake_build(&s, None);
            s
        };
        // llama.cpp on PATH and no builds: PATH stays in use until a build is chosen.
        assert!(!keep_install(engines, &[], true, &stage("b100"), "b100").unwrap().active);
        assert_eq!(active_server(engines, &[]), None);
        set_active(engines, &[], "b100").unwrap();
        assert!(!keep_install(engines, &[], true, &stage("b200"), "b200").unwrap().active);
        assert!(active_server(engines, &[]).unwrap().starts_with(llamacpp_dir(engines).join("b100")));
        // Nothing at all: the first download is the one to use.
        let e = tempfile::tempdir().unwrap();
        let s = staging_dir(e.path(), "b1").unwrap();
        fake_build(&s, None);
        assert!(keep_install(e.path(), &[], false, &s, "b1").unwrap().active);
    }

    #[test]
    fn a_folder_from_settings_is_enough_to_start() {
        let d = tempfile::tempdir().unwrap();
        let (engines, ext) = (d.path().join("engines"), d.path().join("builds"));
        assert_eq!(newest_server(&engines, &[ext.clone()]), None);
        for tag in ["b100", "b200"] {
            std::fs::create_dir_all(ext.join(tag)).unwrap();
            std::fs::write(ext.join(tag).join(server_name()), "x").unwrap();
        }
        assert_eq!(active_server(&engines, &[ext.clone()]), None, "nothing was picked");
        assert_eq!(newest_server(&engines, &[ext.clone()]), Some(ext.join("b200").join(server_name())));
    }

    #[test]
    fn remove_refuses_the_active_build() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        for tag in ["b1", "b2"] {
            let s = staging_dir(engines, tag).unwrap();
            fake_build(&s, None);
            finish_install(engines, &s, tag).unwrap();
        }
        assert!(remove_build(engines, "b2").is_err());
        remove_build(engines, "b1").unwrap();
        assert_eq!(list_builds(engines, &[]).len(), 1);
    }

    #[test]
    fn reinstalling_a_tag_replaces_only_that_folder() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        let s = staging_dir(engines, "b5").unwrap();
        fake_build(&s, None);
        finish_install(engines, &s, "b5").unwrap();
        let s = staging_dir(engines, "b5").unwrap();
        fake_build(&s, None);
        std::fs::write(s.join("marker"), b"new").unwrap();
        finish_install(engines, &s, "b5").unwrap();
        assert!(engines.join("llamacpp").join("b5").join("marker").is_file());
        assert_eq!(list_builds(engines, &[]).len(), 1);
    }

    #[test]
    fn staging_without_a_server_is_refused_and_bad_tags_too() {
        let d = tempfile::tempdir().unwrap();
        let s = staging_dir(d.path(), "b7").unwrap();
        std::fs::create_dir_all(&s).unwrap();
        assert!(finish_install(d.path(), &s, "b7").is_err());
        for bad in ["", "current", "../x", "a/b", ".hidden"] {
            assert!(staging_dir(d.path(), bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn legacy_current_folder_and_external_builds() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path().join("engines");
        fake_build(&engines.join("llamacpp").join("current"), Some("b50"));
        let ext = d.path().join("ai-llama");
        fake_build(&ext.join("b60"), None);
        fake_build(&ext.join("build").join("x"), None); // no server at the top: listed only if found
        let builds = list_builds(&engines, &[ext.clone()]);
        let legacy = builds.iter().find(|b| b.id == "current").unwrap();
        assert_eq!(legacy.tag, "b50");
        assert!(legacy.active, "the old install stays active until the user picks another");
        let external = builds.iter().find(|b| b.tag == "b60").unwrap();
        assert!(!external.managed && !external.active);
        assert_eq!(builds[0].tag, "b60", "newest first");

        // An external build can be made active, but never removed by Anvil.
        set_active(&engines, &[ext.clone()], &external.id).unwrap();
        assert!(active_server(&engines, &[ext.clone()]).unwrap().starts_with(&ext));
        assert!(remove_build(&engines, &external.id).is_err());
        assert!(ext.join("b60").join(server_name()).is_file());
    }

    #[test]
    fn build_numbers() {
        assert_eq!(build_number("b11541"), Some(11541));
        assert_eq!(build_number("b11541-abc"), Some(11541));
        assert_eq!(build_number("llama-b11541-bin-win-cuda-12.4-x64"), Some(11541));
        assert_eq!(build_number("current"), None);
        assert_eq!(build_number("llama.cpp"), None);
        assert_eq!(build_number("build"), None);
    }

    #[test]
    fn a_source_build_folder_is_one_build() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path().join("engines");
        // `cmake --build build` leaves the server in build/bin; the checkout has other folders.
        let src = d.path().join("src").join("llama.cpp");
        fake_build(&src.join("build").join("bin"), None);
        std::fs::create_dir_all(src.join("tools")).unwrap();
        // A release unpacked as it comes, added as its own folder.
        let rel = d.path().join("llama-b9000-bin-macos-arm64");
        fake_build(&rel, None);
        let builds = list_builds(&engines, &[src.clone(), rel.clone(), src.clone()]);
        assert_eq!(builds.len(), 2, "one entry per folder, no duplicates: {builds:?}");
        assert_eq!(builds[0].tag, "llama-b9000-bin-macos-arm64", "numbered builds sort first");
        let source = builds.iter().find(|b| b.id == src.display().to_string()).unwrap();
        assert_eq!(source.tag, "llama.cpp");
        assert!(source.server.ends_with(server_name()) && !source.managed);
        set_active(&engines, &[src.clone()], &source.id).unwrap();
        assert!(active_server(&engines, &[src.clone()]).unwrap().starts_with(&src));
    }

    #[test]
    fn build_folders_come_from_settings() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().display().to_string();
        set_build_folders(&[real.clone(), "  ".into(), d.path().join("missing").display().to_string()]);
        assert_eq!(build_folders(), vec![d.path().to_path_buf()], "blank and missing folders are skipped");
        set_build_folders(&[]);
        assert!(build_folders().is_empty());
    }

    #[test]
    fn a_moved_active_build_stays_active_as_an_external_build() {
        let engines = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        fake_build(&llamacpp_dir(engines.path()).join("b100"), Some("b100"));
        set_active(engines.path(), &[], "b100").unwrap();
        let stop = std::sync::atomic::AtomicBool::new(false);
        let to = move_build(engines.path(), "b100", other.path(), &stop).unwrap();
        assert!(!llamacpp_dir(engines.path()).join("b100").exists());
        let list = list_builds(engines.path(), &[other.path().to_path_buf()]);
        let b = list.iter().find(|b| b.active).unwrap();
        assert_eq!(PathBuf::from(&b.dir), to);
        assert!(!b.managed);
    }
}
