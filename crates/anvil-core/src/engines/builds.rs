//! Engine versions kept side by side, with one-click rollback and per-profile pins.
//!
//! Engines update often, and an update can drop support for a model that worked the day before.
//! So for the engines Anvil installs itself (llama.cpp, KoboldCpp, llamafile, llama-swap), every
//! version gets its own folder and nothing is deleted unless the user removes it:
//! ```text
//! engines/<folder>/<tag>/<exe>     one folder per installed version (ANVIL_VERSION inside)
//! engines/<folder>/ACTIVE          the version in use: a folder name above, or the absolute
//!                                  path of an external llama.cpp build
//! engines/llamacpp/current/        a llama.cpp build installed by Anvil 0.3 (still listed)
//! engines/<folder>/<exe>           KoboldCpp, llamafile or llama-swap installed before versions
//!                                  were kept (still listed, id "current", tag from VERSION)
//! ```
//! Installing a version puts it next to the old ones and makes it active. A profile can pin a
//! version (`Profile::engine_build`), so one model can stay on the build that runs it while the
//! rest move on. External llama.cpp builds (for example `C:\ai\llama.cpp\b11541`) are listed and
//! can be made active or pinned, but Anvil never removes or changes them.
//!
//! Ollama, LM Studio, Strata and the Python engines install system-wide or update themselves,
//! so Anvil cannot keep two of their versions next to each other.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::versions::version_key;
use super::EngineKind;
use crate::{Error, Result};

/// The engines whose versions Anvil keeps side by side.
pub const KEPT_KINDS: [EngineKind; 4] = [EngineKind::LlamaCpp, EngineKind::KoboldCpp, EngineKind::Llamafile, EngineKind::LlamaSwap];

/// The id of a build installed before versions were kept.
pub const LEGACY_ID: &str = "current";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EngineBuild {
    pub kind: EngineKind,
    /// What `ACTIVE` and a profile's `engine_build` hold for it: the folder name for a managed
    /// build, the absolute folder path for an external one.
    pub id: String,
    /// Release tag (`b11541`, `v1.125.1`): `ANVIL_VERSION` when present, else the folder name.
    pub tag: String,
    pub dir: String,
    /// The executable inside it.
    pub server: String,
    pub active: bool,
    /// Installed by Anvil (can be removed from Anvil); false for external builds.
    pub managed: bool,
}

/// Where an engine's versions live under the engines folder.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layout {
    pub folder: &'static str,
    /// Executable name without `.exe`.
    pub exe: &'static str,
}

pub fn layout(kind: EngineKind) -> Option<Layout> {
    match kind {
        EngineKind::LlamaCpp => Some(Layout { folder: "llamacpp", exe: "llama-server" }),
        EngineKind::KoboldCpp => Some(Layout { folder: "koboldcpp", exe: "koboldcpp" }),
        EngineKind::Llamafile => Some(Layout { folder: "llamafile", exe: "llamafile" }),
        EngineKind::LlamaSwap => Some(Layout { folder: "llama-swap", exe: "llama-swap" }),
        _ => None,
    }
}

fn layout_or_err(kind: EngineKind) -> Result<Layout> {
    layout(kind).ok_or_else(|| Error::Invalid(format!("Anvil does not keep versions of {}", kind.display_name())))
}

/// Folders outside Anvil that hold builds of this engine side by side on this machine
/// (only llama.cpp in `C:\ai\llama.cpp` today).
pub fn default_external_roots(kind: EngineKind) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if cfg!(windows) && kind == EngineKind::LlamaCpp {
        v.push(PathBuf::from(r"C:\ai\llama.cpp"));
    }
    v.into_iter().filter(|p| p.is_dir()).collect()
}

pub fn engine_dir(engines_dir: &Path, kind: EngineKind) -> Option<PathBuf> {
    layout(kind).map(|l| engines_dir.join(l.folder))
}

fn exe_file(exe: &str) -> String {
    if cfg!(windows) { format!("{exe}.exe") } else { exe.to_string() }
}

/// The executable in `dir`, or in `bin`/`build/bin` under it (some zips extract there).
pub fn find_server(dir: &Path, exe: &str) -> Option<PathBuf> {
    for sub in ["", "bin", "build/bin"] {
        for name in [exe_file(exe), exe.to_string()] {
            let p = if sub.is_empty() { dir.join(&name) } else { dir.join(sub).join(&name) };
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Numeric build of a llama.cpp tag (`b11541` -> 11541); other names give `None`.
pub fn build_number(tag: &str) -> Option<u64> {
    tag.strip_prefix('b').and_then(|n| n.split(['-', '.']).next()).and_then(|n| n.parse().ok())
}

fn active_id(root: &Path) -> Option<String> {
    std::fs::read_to_string(root.join("ACTIVE")).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

fn read_tag(file: &Path) -> Option<String> {
    std::fs::read_to_string(file).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// Every build of `kind`, newest first: Anvil's own folders, an install from before versions
/// were kept, and the version folders of each external root (a `current` link there is skipped
/// and marks the build it points to as active when Anvil has no `ACTIVE` of its own).
/// With no `ACTIVE` file, the legacy build is active, else the newest managed one.
/// Engines Anvil does not keep versions of give an empty list.
pub fn list_builds(engines_dir: &Path, kind: EngineKind, external_roots: &[PathBuf]) -> Vec<EngineBuild> {
    let Some(lay) = layout(kind) else { return Vec::new() };
    let root = engines_dir.join(lay.folder);
    let active = active_id(&root);
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&root) {
        for e in entries.flatten() {
            let dir = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if !dir.is_dir() || name.ends_with(".staging") || name.ends_with(".replaced") {
                continue;
            }
            let Some(server) = find_server(&dir, lay.exe) else { continue };
            let tag = read_tag(&dir.join("ANVIL_VERSION")).unwrap_or_else(|| name.clone());
            out.push(EngineBuild {
                kind,
                active: active.as_deref() == Some(name.as_str()),
                id: name,
                tag,
                dir: dir.display().to_string(),
                server: server.display().to_string(),
                managed: true,
            });
        }
    }
    // KoboldCpp, llamafile and llama-swap used to be installed at the top of their folder.
    if kind != EngineKind::LlamaCpp && !out.iter().any(|b| b.id == LEGACY_ID) {
        let flat = root.join(exe_file(lay.exe));
        if flat.is_file() {
            out.push(EngineBuild {
                kind,
                active: active.as_deref() == Some(LEGACY_ID),
                id: LEGACY_ID.into(),
                tag: read_tag(&root.join("VERSION")).unwrap_or_else(|| LEGACY_ID.into()),
                dir: root.display().to_string(),
                server: flat.display().to_string(),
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
            let Some(server) = find_server(&dir, lay.exe) else { continue };
            let id = dir.display().to_string();
            let is_active = match &active {
                Some(a) => *a == id,
                None => out.iter().all(|b| !b.managed) && same_dir(&current, &dir),
            };
            out.push(EngineBuild { kind, active: is_active, tag: name, id, dir: dir.display().to_string(), server: server.display().to_string(), managed: false });
        }
    }
    out.sort_by(|a, b| version_key(&b.tag).cmp(&version_key(&a.tag)).then_with(|| a.id.cmp(&b.id)));
    if !out.iter().any(|b| b.active) && active.as_deref().is_none_or(|a| !out.iter().any(|b| b.id == a)) {
        let pick = out.iter().position(|b| b.id == LEGACY_ID).or_else(|| out.iter().position(|b| b.managed));
        if let Some(i) = pick {
            out[i].active = true;
        }
    }
    out
}

/// The executable of the active build, if any.
pub fn active_server(engines_dir: &Path, kind: EngineKind, external_roots: &[PathBuf]) -> Option<PathBuf> {
    list_builds(engines_dir, kind, external_roots).into_iter().find(|b| b.active).map(|b| PathBuf::from(b.server))
}

/// The build a profile launches: the pinned one when `pinned` is set, else the active one.
/// A pin to a build that is gone is an error that names it, rather than a silent switch to
/// another version (the pin exists because the other versions may not run this model).
pub fn build_for(engines_dir: &Path, kind: EngineKind, external_roots: &[PathBuf], pinned: Option<&str>) -> Result<Option<EngineBuild>> {
    let all = list_builds(engines_dir, kind, external_roots);
    match pinned.map(str::trim).filter(|p| !p.is_empty()) {
        Some(id) => all
            .into_iter()
            .find(|b| b.id == id || b.tag == id)
            .map(Some)
            .ok_or_else(|| Error::Invalid(format!("this profile is pinned to {} {id}, which is no longer installed; install it again or clear the pin", kind.display_name()))),
        None => Ok(all.into_iter().find(|b| b.active)),
    }
}

/// Make a listed build the active one (one click rollback or roll forward).
pub fn set_active(engines_dir: &Path, kind: EngineKind, external_roots: &[PathBuf], id: &str) -> Result<EngineBuild> {
    let lay = layout_or_err(kind)?;
    let build = list_builds(engines_dir, kind, external_roots)
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| Error::Invalid(format!("no {} build '{id}'", kind.display_name())))?;
    let root = engines_dir.join(lay.folder);
    std::fs::create_dir_all(&root)?;
    let tmp = root.join("ACTIVE.tmp");
    std::fs::write(&tmp, id)?;
    std::fs::rename(&tmp, root.join("ACTIVE"))?;
    Ok(EngineBuild { active: true, ..build })
}

/// A release tag that is safe as a folder name and in a URL path.
pub fn check_tag(tag: &str) -> Result<()> {
    let ok = !tag.is_empty()
        && tag.len() <= 100
        && tag != LEGACY_ID
        && !tag.starts_with('.')
        && !tag.contains("..")
        && !tag.ends_with(".staging")
        && !tag.ends_with(".replaced")
        && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    if ok { Ok(()) } else { Err(Error::Invalid(format!("invalid release tag '{tag}'"))) }
}

/// Where a new build with `tag` is unpacked before `finish_install` moves it into place.
pub fn staging_dir(engines_dir: &Path, kind: EngineKind, tag: &str) -> Result<PathBuf> {
    let lay = layout_or_err(kind)?;
    check_tag(tag)?;
    Ok(engines_dir.join(lay.folder).join(format!("{tag}.staging")))
}

/// Move a finished folder (it must hold the executable) to `engines/<folder>/<tag>`, record the
/// tag and make it active. Other builds stay where they are. Reinstalling a tag that exists
/// replaces that one folder only.
pub fn finish_install(engines_dir: &Path, kind: EngineKind, staging: &Path, tag: &str) -> Result<EngineBuild> {
    let lay = layout_or_err(kind)?;
    check_tag(tag)?;
    if find_server(staging, lay.exe).is_none() {
        return Err(Error::Other(format!("the {tag} download has no {}", exe_file(lay.exe))));
    }
    std::fs::write(staging.join("ANVIL_VERSION"), tag)?;
    let root = engines_dir.join(lay.folder);
    let target = root.join(tag);
    if target.exists() {
        let old = root.join(format!("{tag}.replaced"));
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
    set_active(engines_dir, kind, &[], tag)
}

/// Remove a managed build. Refuses the active build and external builds. The legacy build of a
/// release-file engine sits at the top of the engine folder, so only its executable and
/// `VERSION` file are removed, never the folder with the other versions in it.
pub fn remove_build(engines_dir: &Path, kind: EngineKind, id: &str) -> Result<()> {
    let lay = layout_or_err(kind)?;
    let build = list_builds(engines_dir, kind, &[])
        .into_iter()
        .find(|b| b.id == id && b.managed)
        .ok_or_else(|| Error::Invalid(format!("no Anvil-installed {} build '{id}'", kind.display_name())))?;
    if build.active {
        return Err(Error::Invalid("switch to another build before removing the active one".into()));
    }
    let root = engines_dir.join(lay.folder);
    if Path::new(&build.dir) == root {
        std::fs::remove_file(&build.server)?;
        let _ = std::fs::remove_file(root.join("VERSION"));
    } else {
        std::fs::remove_dir_all(build.dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LLAMA: EngineKind = EngineKind::LlamaCpp;
    const KOBOLD: EngineKind = EngineKind::KoboldCpp;

    fn fake_build(dir: &Path, exe: &str, tag: Option<&str>) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(exe_file(exe)), b"exe").unwrap();
        if let Some(t) = tag {
            std::fs::write(dir.join("ANVIL_VERSION"), t).unwrap();
        }
    }

    fn install(engines: &Path, kind: EngineKind, tag: &str) -> EngineBuild {
        let s = staging_dir(engines, kind, tag).unwrap();
        fake_build(&s, layout(kind).unwrap().exe, None);
        finish_install(engines, kind, &s, tag).unwrap()
    }

    #[test]
    fn installs_side_by_side_and_rolls_back() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        for tag in ["b100", "b200"] {
            assert!(install(engines, LLAMA, tag).active);
        }
        let builds = list_builds(engines, LLAMA, &[]);
        assert_eq!(builds.iter().map(|b| b.tag.as_str()).collect::<Vec<_>>(), vec!["b200", "b100"]);
        assert!(builds[0].active && !builds[1].active);
        assert!(active_server(engines, LLAMA, &[]).unwrap().starts_with(engines.join("llamacpp").join("b200")));

        // Roll back with one call; the newer build stays on disk.
        set_active(engines, LLAMA, &[], "b100").unwrap();
        assert!(active_server(engines, LLAMA, &[]).unwrap().starts_with(engines.join("llamacpp").join("b100")));
        assert!(engines.join("llamacpp").join("b200").join(exe_file("llama-server")).is_file());
        assert!(set_active(engines, LLAMA, &[], "b999").is_err());
    }

    #[test]
    fn release_engines_keep_versions_too_sorted_by_version() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        for tag in ["v1.9.0", "v1.125.1", "v1.100"] {
            install(engines, KOBOLD, tag);
        }
        let builds = list_builds(engines, KOBOLD, &[]);
        assert_eq!(builds.iter().map(|b| b.tag.as_str()).collect::<Vec<_>>(), vec!["v1.125.1", "v1.100", "v1.9.0"]);
        assert!(builds[1].active, "the last one installed is active");
        assert!(builds.iter().all(|b| b.kind == KOBOLD && b.managed));
        assert!(list_builds(engines, EngineKind::Llamafile, &[]).is_empty());
        assert!(list_builds(engines, EngineKind::Ollama, &[]).is_empty());
        assert!(staging_dir(engines, EngineKind::Ollama, "v1").is_err());
    }

    #[test]
    fn legacy_flat_install_is_listed_kept_and_removed_alone() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        let root = engines.join("koboldcpp");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(exe_file("koboldcpp")), b"old").unwrap();
        std::fs::write(root.join("VERSION"), "v1.100\n").unwrap();
        let builds = list_builds(engines, KOBOLD, &[]);
        assert_eq!(builds.len(), 1);
        assert_eq!((builds[0].id.as_str(), builds[0].tag.as_str(), builds[0].active), (LEGACY_ID, "v1.100", true));

        // Updating keeps the old one next to the new one.
        install(engines, KOBOLD, "v1.125.1");
        let builds = list_builds(engines, KOBOLD, &[]);
        assert_eq!(builds.iter().map(|b| (b.id.as_str(), b.active)).collect::<Vec<_>>(), vec![("v1.125.1", true), (LEGACY_ID, false)]);
        set_active(engines, KOBOLD, &[], LEGACY_ID).unwrap();
        assert_eq!(active_server(engines, KOBOLD, &[]).unwrap(), root.join(exe_file("koboldcpp")));

        // Removing the legacy build deletes its file, never the folder holding the other version.
        set_active(engines, KOBOLD, &[], "v1.125.1").unwrap();
        remove_build(engines, KOBOLD, LEGACY_ID).unwrap();
        assert!(!root.join(exe_file("koboldcpp")).exists() && !root.join("VERSION").exists());
        assert!(root.join("v1.125.1").join(exe_file("koboldcpp")).is_file());
        assert_eq!(list_builds(engines, KOBOLD, &[]).len(), 1);
    }

    #[test]
    fn a_pin_picks_its_build_and_fails_loudly_when_it_is_gone() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        install(engines, LLAMA, "b100");
        install(engines, LLAMA, "b200");
        assert_eq!(build_for(engines, LLAMA, &[], None).unwrap().unwrap().tag, "b200");
        assert_eq!(build_for(engines, LLAMA, &[], Some("  ")).unwrap().unwrap().tag, "b200");
        assert_eq!(build_for(engines, LLAMA, &[], Some("b100")).unwrap().unwrap().tag, "b100");
        let err = build_for(engines, LLAMA, &[], Some("b50")).unwrap_err().to_string();
        assert!(err.contains("b50") && err.contains("no longer installed"), "{err}");
        assert_eq!(build_for(engines, EngineKind::Ollama, &[], None).unwrap(), None);
    }

    #[test]
    fn remove_refuses_the_active_build() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        for tag in ["b1", "b2"] {
            install(engines, LLAMA, tag);
        }
        assert!(remove_build(engines, LLAMA, "b2").is_err());
        remove_build(engines, LLAMA, "b1").unwrap();
        assert_eq!(list_builds(engines, LLAMA, &[]).len(), 1);
    }

    #[test]
    fn reinstalling_a_tag_replaces_only_that_folder() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path();
        install(engines, LLAMA, "b5");
        let s = staging_dir(engines, LLAMA, "b5").unwrap();
        fake_build(&s, "llama-server", None);
        std::fs::write(s.join("marker"), b"new").unwrap();
        finish_install(engines, LLAMA, &s, "b5").unwrap();
        assert!(engines.join("llamacpp").join("b5").join("marker").is_file());
        assert_eq!(list_builds(engines, LLAMA, &[]).len(), 1);
    }

    #[test]
    fn staging_without_a_server_is_refused_and_bad_tags_too() {
        let d = tempfile::tempdir().unwrap();
        let s = staging_dir(d.path(), LLAMA, "b7").unwrap();
        std::fs::create_dir_all(&s).unwrap();
        assert!(finish_install(d.path(), LLAMA, &s, "b7").is_err());
        for bad in ["", "current", "../x", "a/b", "a\\b", ".hidden", "b1 b2", "x.staging", "v1?x=1"] {
            assert!(staging_dir(d.path(), LLAMA, bad).is_err(), "{bad}");
        }
        for good in ["b11541", "v1.125.1", "0.10.6", "v278", "v1.0.0-rc1"] {
            assert!(check_tag(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn legacy_current_folder_and_external_builds() {
        let d = tempfile::tempdir().unwrap();
        let engines = d.path().join("engines");
        fake_build(&engines.join("llamacpp").join("current"), "llama-server", Some("b50"));
        let ext = d.path().join("ai-llama");
        fake_build(&ext.join("b60"), "llama-server", None);
        fake_build(&ext.join("build").join("x"), "llama-server", None); // no server at the top: listed only if found
        let builds = list_builds(&engines, LLAMA, &[ext.clone()]);
        let legacy = builds.iter().find(|b| b.id == "current").unwrap();
        assert_eq!(legacy.tag, "b50");
        assert!(legacy.active, "the old install stays active until the user picks another");
        let external = builds.iter().find(|b| b.tag == "b60").unwrap();
        assert!(!external.managed && !external.active);
        assert_eq!(builds[0].tag, "b60", "newest first");

        // An external build can be made active, but never removed by Anvil.
        set_active(&engines, LLAMA, &[ext.clone()], &external.id).unwrap();
        assert!(active_server(&engines, LLAMA, &[ext.clone()]).unwrap().starts_with(&ext));
        assert!(remove_build(&engines, LLAMA, &external.id).is_err());
        assert!(ext.join("b60").join(exe_file("llama-server")).is_file());
    }

    #[test]
    fn build_numbers() {
        assert_eq!(build_number("b11541"), Some(11541));
        assert_eq!(build_number("b11541-abc"), Some(11541));
        assert_eq!(build_number("current"), None);
    }
}
