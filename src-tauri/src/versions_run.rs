//! Engine versions: which engines are behind their latest release, and several versions of one
//! engine side by side (list, download several at once, switch, remove). The logic lives in
//! `anvil_core::engines::{versions, builds, kept, release_install}`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anvil_core::downloads::Throttle;
use anvil_core::engines::install::{self, LlamaCppChannel, Os, Release, ReleaseRow};
use anvil_core::engines::kept::{self, EngineVersion};
use anvil_core::engines::release_install::{self, InstallOptions};
use anvil_core::engines::versions::{self, UpdateCheck};
use anvil_core::engines::{builds, EngineKind};
use anvil_core::hardware;
use anvil_core::{Error, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands::{emit_done, engine_name, futures_join, install_llamacpp, run_version, JobProgress};
use crate::AppState;

/// Engine installs run one at a time: "Update all" would otherwise hold several releases of
/// hundreds of MB in memory at once and split the line between them.
static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) async fn turn(app: &AppHandle, job: u64) -> tokio::sync::MutexGuard<'static, ()> {
    if let Ok(t) = TURN.try_lock() {
        return t;
    }
    say(app, job, "Waiting for another engine to finish installing".into());
    TURN.lock().await
}

fn say(app: &AppHandle, job: u64, msg: String) {
    let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: msg });
}

/// The newest CUDA this machine's NVIDIA card and driver run (12 when they are too old for 13).
pub(crate) fn cuda_limit(hw: &hardware::HardwareInfo) -> Option<u32> {
    let card = hw.gpus.iter().filter(|g| g.vendor == install::GpuVendor::Nvidia).max_by_key(|g| g.vram_total_mb)?;
    install::cuda_major_limit(&card.name, card.driver.as_deref())
}

/// Refuse to touch a version while Anvil runs it: Windows would delete everything but the
/// program itself and leave a broken folder.
pub(crate) fn refuse_running(state: &AppState, dir: &Path) -> Result<()> {
    match state.running.records().into_iter().find(|r| r.alive && r.command.first().is_some_and(|c| Path::new(c).starts_with(dir))) {
        Some(r) => Err(Error::Invalid(format!("{} is running from {}; stop it first", r.engine.display_name(), dir.display()))),
        None => Ok(()),
    }
}

// ─── Latest releases ───

#[derive(Clone)]
struct Latest {
    version: String,
    source: String,
    url: String,
}

/// How long an answer from GitHub or PyPI is used again. GitHub allows 60 requests an hour
/// without a token, and one check of every engine takes about ten.
const LATEST_TTL: Duration = Duration::from_secs(60 * 60);

/// The engine, and whether llama.cpp nightlies are wanted.
type Key = (EngineKind, bool);
type Cache<T> = Mutex<Option<HashMap<Key, (Instant, T)>>>;
static LATEST: Cache<Latest> = Mutex::new(None);
static RELEASES: Cache<Vec<ReleaseRow>> = Mutex::new(None);

fn cached<T: Clone>(cache: &Cache<T>, key: Key) -> Option<T> {
    cache.lock().ok()?.as_ref()?.get(&key).filter(|(at, _)| at.elapsed() < LATEST_TTL).map(|(_, v)| v.clone())
}

fn remember<T>(cache: &Cache<T>, key: Key, v: T) {
    if let Ok(mut c) = cache.lock() {
        c.get_or_insert_with(HashMap::new).insert(key, (Instant::now(), v));
    }
}

fn key(kind: EngineKind, channel: LlamaCppChannel) -> Key {
    (kind, channel == LlamaCppChannel::Nightly)
}

/// The newest version of an engine, or why it could not be read.
async fn latest(kind: EngineKind, channel: LlamaCppChannel, force: bool) -> std::result::Result<Latest, String> {
    let Some(repo) = versions::release_repo(kind) else { return Err(format!("{} updates itself in its app", kind.display_name())) };
    if let Some(l) = cached(&LATEST, key(kind, channel)).filter(|_| !force) {
        return Ok(l);
    }
    let found = if kind == EngineKind::MlxLm {
        // pip, uv and pipx install what PyPI has, so PyPI is the latest version.
        let version = crate::mlx_run::latest_version().await.map_err(|e| format!("could not read PyPI: {e}"))?;
        Latest { version, source: "pypi.org/project/mlx-lm".into(), url: "https://github.com/ml-explore/mlx-lm/releases".into() }
    } else {
        // latest_engine_release: llama.cpp's "latest" release is a v1.x tag, not a build, so a
        // build 1,500 versions old read "newer than the latest release".
        let r = install::latest_engine_release(repo, channel).await.map_err(|e| format!("could not read github.com/{repo}: {e}"))?;
        let version = versions::tag_version(kind, &r.tag).ok_or_else(|| format!("the newest release of github.com/{repo} is another package ({})", r.tag))?;
        Latest { version, source: format!("github.com/{repo} releases"), url: r.notes_url }
    };
    remember(&LATEST, key(kind, channel), found.clone());
    Ok(found)
}

fn channel_of(state: &AppState) -> LlamaCppChannel {
    state.store.settings().map(|s| s.llamacpp_channel).unwrap_or_default()
}

/// The version an installed engine says it is, and whether the user keeps it on an older one.
fn installed(kind: EngineKind, dir: &Path) -> (bool, Option<String>, bool) {
    let inst = install::find_installation(kind, dir);
    let Some(exe) = inst.path else { return (inst.installed, None, false) };
    let list = list_versions(kind, dir);
    let held = kept::held(&list);
    // An external build is listed under its folder name ("llama.cpp"), not a build tag: its
    // --version says which build it is.
    if kind == EngineKind::LlamaCpp {
        if let Some(v) = list.iter().find(|v| v.in_use && install::is_build_tag(&v.version)) {
            return (true, Some(v.version.clone()), held);
        }
    }
    let version = if kind == EngineKind::MlxLm {
        // mlx_lm.server has no --version: ask the Python of its own environment.
        crate::mlx_run::installed_version(&exe)
    } else {
        run_version(&exe, versions::version_args(kind), Duration::from_secs(15)).and_then(|out| versions::parse_version_output(kind, &out))
    };
    (true, version, held)
}

/// Installed versus latest version of each engine. Installed versions come from the engine's
/// `--version` (or the active llama.cpp build), or from its server for engines Anvil only
/// connects to; latest from its official releases, asked at most once an hour unless `force`.
#[tauri::command]
pub async fn engine_updates(state: State<'_, AppState>, force: Option<bool>) -> Result<Vec<UpdateCheck>> {
    let dir = state.store.engines_dir();
    let channel = channel_of(&state);
    let force = force.unwrap_or(false);
    let mut asked: Vec<(EngineKind, Option<String>)> = versions::UPDATE_KINDS.into_iter().map(|k| (k, None)).collect();
    for s in crate::engine_extras::sweep(&state).await.unwrap_or_default() {
        if s.running && versions::checked_while_running(s.kind) && s.version.is_some() && !asked.iter().any(|(k, _)| *k == s.kind) {
            asked.push((s.kind, s.version));
        }
    }
    let checks = asked.into_iter().map(|(kind, served)| {
        let dir = dir.clone();
        async move {
            let running = served.is_some();
            let (is_installed, installed, held) = match served {
                Some(v) => (true, Some(v), false),
                None => tokio::task::spawn_blocking(move || installed(kind, &dir)).await.unwrap_or((false, None, false)),
            };
            let (version, source, url) = match latest(kind, channel, force).await {
                Ok(l) => (Some(l.version), l.source, l.url),
                Err(why) => (None, why, String::new()),
            };
            UpdateCheck {
                kind,
                name: engine_name(kind),
                state: versions::compare(installed.as_deref(), version.as_deref(), is_installed),
                installed,
                latest: version,
                source,
                release_url: if url.is_empty() { install::install_plan(kind, Os::current()).official_url } else { url },
                held,
                running,
            }
        }
    });
    Ok(futures_join(checks).await)
}

// ─── Versions side by side ───

/// Every version of `kind` on this machine (empty for engines that keep only one).
fn list_versions(kind: EngineKind, dir: &Path) -> Vec<EngineVersion> {
    if kind != EngineKind::LlamaCpp {
        return kept::list(dir, kind, Os::current(), &install::versions_elsewhere(kind, dir));
    }
    let mut out: Vec<EngineVersion> = builds::list_builds(dir, &builds::build_folders())
        .into_iter()
        .map(|b| EngineVersion { kind, id: b.id, version: b.tag, dir: b.dir, path: b.server, in_use: b.active, managed: b.managed })
        .collect();
    if let Some(p) = install::which("llama-server").filter(|p| !out.iter().any(|v| Path::new(&v.path) == p)) {
        let in_use = !out.iter().any(|v| v.in_use);
        let folder = p.parent().unwrap_or(&p).display().to_string();
        out.push(EngineVersion { kind, id: kept::SYSTEM.into(), version: String::new(), dir: folder, path: p.display().to_string(), in_use, managed: false });
    }
    out
}

#[derive(Serialize)]
pub struct EngineVersions {
    kind: EngineKind,
    versions: Vec<EngineVersion>,
    /// Anvil can download other versions.
    can_download: bool,
    /// A folder of versions the user keeps can be added here (llama.cpp's are in Settings).
    can_add_folder: bool,
}

/// A PATH install has no version label on disk. The update planner requests a read-only
/// inventory. Leave that version unknown instead of running an executable to find out.
fn fill_versions(entries: &mut [EngineVersion], probe: Option<bool>, mut read: impl FnMut(&str) -> Option<String>) {
    for v in entries.iter_mut().filter(|v| v.version.is_empty()) {
        let version = if probe == Some(false) { None } else { read(&v.path) };
        v.version = version.unwrap_or_else(|| "unknown".into());
    }
}

#[tauri::command]
pub async fn engine_versions(state: State<'_, AppState>, kind: EngineKind, probe: Option<bool>) -> Result<EngineVersions> {
    let dir = state.store.engines_dir();
    let versions = tokio::task::spawn_blocking(move || {
        let mut l = list_versions(kind, &dir);
        fill_versions(&mut l, probe, |path| {
            run_version(path, versions::version_args(kind), Duration::from_secs(15)).and_then(|o| versions::parse_version_output(kind, &o))
        });
        l
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?;
    Ok(EngineVersions { kind, versions, can_download: downloadable(kind), can_add_folder: kept::keeps(kind) })
}

/// Engines whose release files Anvil downloads itself. Strata's installer refuses releases older
/// than the newest it has seen, so its older versions are only the ones already on disk.
fn downloadable(kind: EngineKind) -> bool {
    kind == EngineKind::LlamaCpp || release_install::release_source(kind).is_some()
}

/// Recent releases of an engine Anvil downloads, with the download size for this machine.
#[tauri::command]
pub async fn engine_releases(state: State<'_, AppState>, kind: EngineKind, force: Option<bool>) -> Result<Vec<ReleaseRow>> {
    let repo = versions::release_repo(kind).filter(|_| downloadable(kind)).ok_or_else(|| Error::Invalid(format!("Anvil does not download versions of {}", kind.display_name())))?;
    let channel = channel_of(&state);
    let force = force.unwrap_or(false);
    if let Some(rows) = cached(&RELEASES, key(kind, channel)).filter(|_| !force) {
        return Ok(rows);
    }
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let (os, gpu, arch) = (Os::current(), hw.primary_gpu_vendor(), std::env::consts::ARCH);
    let limit = cuda_limit(&hw);
    let size_of = |r: &Release| {
        if kind == EngineKind::LlamaCpp {
            install::choose_llamacpp_asset_for(&r.assets, os, gpu, arch, limit).map(|p| p.main.size + p.extra.iter().map(|a| a.size).sum::<u64>())
        } else {
            release_install::choose_asset(kind, &r.assets, os, gpu, arch).map(|a| a.size)
        }
    };
    let list = install::release_list(repo).await?;
    let newest = install::latest_engine_release(repo, channel).await.ok();
    let mut rows = install::release_rows(&list, kind == EngineKind::LlamaCpp, newest.as_ref().map(|r| r.tag.as_str()), size_of);
    // llama.cpp makes several builds a day, so the one its stable release names is further back
    // than the list goes.
    if let Some(r) = newest.filter(|r| !rows.iter().any(|x| x.tag == r.tag)) {
        rows.insert(0, ReleaseRow { size: size_of(&r), tag: r.tag, published_at: r.published_at, notes_url: r.notes_url, prerelease: false, recommended: true });
    }
    remember(&RELEASES, key(kind, channel), rows.clone());
    Ok(rows)
}

/// [`release_install::install_release`] for this machine. `keep` names
/// a version to download without switching to it.
pub(crate) async fn install_release(app: &AppHandle, job: u64, engines_dir: &Path, kind: EngineKind, keep: Option<&str>, throttle: &Throttle, cancel: &AtomicBool) -> Result<String> {
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let opts = InstallOptions { tag: keep, keep_current: keep.is_some(), throttle: Some(throttle) };
    release_install::install_release(engines_dir, kind, (Os::current(), hw.primary_gpu_vendor(), std::env::consts::ARCH), opts, cancel, |m| say(app, job, m)).await
}

/// Download several versions, one after the other, as one job. The version in use stays the one
/// in use. A version that fails does not stop the others; the job's message names it.
#[tauri::command]
pub fn engine_versions_download(app: AppHandle, state: State<'_, AppState>, kind: EngineKind, tags: Vec<String>) -> Result<u64> {
    let tags: Vec<String> = tags.iter().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
    if !downloadable(kind) || tags.is_empty() {
        return Err(Error::Invalid(format!("pick a version of {} to download", kind.display_name())));
    }
    if let Some(bad) = tags.iter().find(|t| kind == EngineKind::LlamaCpp && !install::is_build_tag(t)) {
        return Err(Error::Invalid(format!("'{bad}' is not a llama.cpp build; they are named like b11541")));
    }
    let (job, cancel) = state.jobs.begin();
    let jobs = state.jobs.clone();
    let engines_dir = state.store.engines_dir();
    let channel = channel_of(&state);
    let throttle = state.downloads.throttle();
    tauri::async_runtime::spawn(async move {
        let _turn = turn(&app, job).await;
        let (mut done, mut failed) = (Vec::new(), Vec::new());
        for tag in &tags {
            if cancel.load(Ordering::Relaxed) {
                failed.push("stopped".to_string());
                break;
            }
            let r = if kind != EngineKind::LlamaCpp {
                install_release(&app, job, &engines_dir, kind, Some(tag), &throttle, &cancel).await.map(|_| ())
            } else if builds::list_builds(&engines_dir, &[]).iter().any(|b| b.id == *tag) {
                Ok(())
            } else {
                install_llamacpp(&app, job, engines_dir.clone(), channel, Some(tag), &throttle, cancel.clone()).await.map(|_| ())
            };
            match r {
                Ok(()) => done.push(tag.clone()),
                Err(_) if cancel.load(Ordering::Relaxed) => {
                    failed.push("stopped".to_string());
                    break;
                }
                Err(e) => failed.push(format!("{tag}: {e}")),
            }
        }
        jobs.end(job);
        let r = match (failed.is_empty(), done.is_empty()) {
            (true, _) => Ok(Some(done.join(", "))),
            (false, true) => Err(Error::Other(failed.join("; "))),
            (false, false) => Err(Error::Other(format!("{}. Downloaded: {}", failed.join("; "), done.join(", ")))),
        };
        emit_done(&app, job, "install", r);
    });
    Ok(job)
}

/// Start this version from now on.
#[tauri::command(async)]
pub fn engine_version_use(state: State<'_, AppState>, kind: EngineKind, id: String) -> Result<()> {
    let dir = state.store.engines_dir();
    match kind {
        EngineKind::LlamaCpp if id == kept::SYSTEM => builds::use_path(&dir),
        EngineKind::LlamaCpp => builds::set_active(&dir, &builds::build_folders(), &id).map(|_| ()),
        _ => kept::set_active(&dir, kind, Os::current(), &install::versions_elsewhere(kind, &dir), &id).map(|_| ()),
    }
}

/// Delete versions Anvil downloaded: never the one in use, one that runs, or one it did not
/// download. Stops at the first refusal.
#[tauri::command(async)]
pub fn engine_versions_remove(state: State<'_, AppState>, kind: EngineKind, ids: Vec<String>) -> Result<()> {
    let dir = state.store.engines_dir();
    for id in &ids {
        if let Some(v) = list_versions(kind, &dir).into_iter().find(|v| v.id == *id) {
            // The path, not the folder: a single copy from before 0.8 shares it with the others.
            let at = if id == "." { v.path } else { v.dir };
            refuse_running(&state, Path::new(&at))?;
        }
        match kind {
            EngineKind::LlamaCpp => builds::remove_build(&dir, id)?,
            _ => kept::remove(&dir, kind, Os::current(), &install::versions_elsewhere(kind, &dir), id)?,
        }
    }
    Ok(())
}

/// List the versions in a folder the user keeps themselves. Returns how many it holds.
#[tauri::command(async)]
pub fn engine_versions_add_folder(state: State<'_, AppState>, kind: EngineKind, folder: String) -> Result<usize> {
    kept::add_folder(&state.store.engines_dir(), kind, Os::current(), &folder)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_inspection_never_runs_an_unlabelled_executable() {
        let unlabelled = EngineVersion {
            kind: EngineKind::LlamaCpp,
            id: "system".into(),
            version: String::new(),
            dir: String::new(),
            path: "fixture".into(),
            in_use: true,
            managed: false,
        };
        let mut entries = [unlabelled.clone(), EngineVersion { version: "b12".into(), ..unlabelled }];
        fill_versions(&mut entries, Some(false), |_| panic!("must not probe"));
        assert_eq!(entries[0].version, "unknown");
        assert_eq!(entries[1].version, "b12");

        // The existing Versions dialog still asks a copy on PATH about itself.
        entries[0].version.clear();
        let mut probes = 0;
        fill_versions(&mut entries, None, |_| { probes += 1; Some("b23".into()) });
        assert_eq!(probes, 1);
        assert_eq!(entries[0].version, "b23");
        assert_eq!(entries[1].version, "b12");
    }
}
