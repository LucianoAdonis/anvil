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
//! deleted unless the user removes a build. External builds (for example `C:\ai\llama.cpp\b11541`)
//! are listed and can be made active, but Anvil never removes or changes them.

use std::path::{Path, PathBuf};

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

/// Folders outside Anvil that hold llama.cpp builds side by side on this machine.
pub fn default_external_roots() -> Vec<PathBuf> {
    let mut v = Vec::new();
    if cfg!(windows) {
        v.push(PathBuf::from(r"C:\ai\llama.cpp"));
    }
    v.into_iter().filter(|p| p.is_dir()).collect()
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

/// Numeric build of a tag (`b11541` -> 11541) for sorting; other names sort first.
pub fn build_number(tag: &str) -> Option<u64> {
    tag.strip_prefix('b').and_then(|n| n.split(['-', '.']).next()).and_then(|n| n.parse().ok())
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

/// Every build: managed ones under `engines/llamacpp`, plus the version folders of each
/// external root (folders with `llama-server`; a `current` link there is skipped and marks the
/// build it points to as active when Anvil has no `ACTIVE` of its own).
/// Sorted newest first by build number.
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

/// Make a listed build the active one (one click rollback or roll forward).
pub fn set_active(engines_dir: &Path, external_roots: &[PathBuf], id: &str) -> Result<LlamaCppBuild> {
    let build = list_builds(engines_dir, external_roots)
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| Error::Invalid(format!("no llama.cpp build '{id}'")))?;
    let root = llamacpp_dir(engines_dir);
    std::fs::create_dir_all(&root)?;
    let tmp = root.join("ACTIVE.tmp");
    std::fs::write(&tmp, id)?;
    std::fs::rename(&tmp, root.join("ACTIVE"))?;
    Ok(LlamaCppBuild { active: true, ..build })
}

/// Where a new build with `tag` is unpacked before `finish_install` moves it into place.
pub fn staging_dir(engines_dir: &Path, tag: &str) -> Result<PathBuf> {
    check_tag(tag)?;
    Ok(llamacpp_dir(engines_dir).join(format!("{tag}.staging")))
}

fn check_tag(tag: &str) -> Result<()> {
    if tag.is_empty() || tag == "current" || tag.contains(['/', '\\', ':']) || tag.contains("..") || tag.starts_with('.') {
        return Err(Error::Invalid(format!("invalid llama.cpp tag '{tag}'")));
    }
    Ok(())
}

/// Move a finished staging folder to `engines/llamacpp/<tag>`, record the tag and make it
/// active. The previous builds stay where they are. Reinstalling a tag that exists replaces
/// that one folder only (never the active build of another tag).
pub fn finish_install(engines_dir: &Path, staging: &Path, tag: &str) -> Result<LlamaCppBuild> {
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
    set_active(engines_dir, &[], tag)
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
        assert_eq!(build_number("current"), None);
    }
}
