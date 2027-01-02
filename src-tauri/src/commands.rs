//! Commands the UI calls. Long work (installs, downloads, benchmarks) runs as a job that emits
//! `job://progress` events and a final `job://done` event; the command returns the job id at once.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use anvil_core::bench::runner::{self, Progress, RunConfig};
use anvil_core::bench::{report, suite, BenchResult};
use anvil_core::engines::install::{self, InstallPlan, Installation, Os};
use anvil_core::engines::{detect, EngineKind, EngineStatus};
use anvil_core::hardware::{self, HardwareInfo};
use anvil_core::hf;
use anvil_core::library::{fit, gguf, link, scan};
use anvil_core::profiles::Profile;
use anvil_core::store::Settings;
use anvil_core::{Error, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::engine_guard;
use crate::engines_run::{Claim, StartedEngine};
use crate::AppState;
use anvil_core::engines::start_guard::{self, StartDecision};

#[derive(Default)]
pub struct Jobs {
    next: AtomicU64,
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    /// The benchmark job running now. One at a time: two overlapping runs share the engine and
    /// both read slow, yet were saved as valid results.
    bench: Mutex<Option<u64>>,
    /// Called with `true` when a benchmark starts and `false` when it ends (the download queue
    /// waits meanwhile, `Downloads::hold`).
    bench_hook: Mutex<Option<BenchHook>>,
}

type BenchHook = Arc<dyn Fn(bool) + Send + Sync>;

impl Jobs {
    pub fn set_bench_hook(&self, hook: impl Fn(bool) + Send + Sync + 'static) {
        *self.bench_hook.lock().unwrap() = Some(Arc::new(hook));
    }
    fn bench_changed(&self, running: bool) {
        let hook = self.bench_hook.lock().unwrap().clone();
        if let Some(h) = hook {
            h(running);
        }
    }
    fn start(&self) -> (u64, Arc<AtomicBool>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let flag = Arc::new(AtomicBool::new(false));
        self.cancels.lock().unwrap().insert(id, flag.clone());
        (id, flag)
    }
    fn finish(&self, id: u64) {
        self.cancels.lock().unwrap().remove(&id);
        let ended = {
            let mut b = self.bench.lock().unwrap();
            let ended = *b == Some(id);
            if ended {
                *b = None;
            }
            ended
        };
        if ended {
            self.bench_changed(false);
        }
    }
    /// Start a benchmark job, or refuse while another one runs.
    fn start_bench(&self) -> Result<(u64, Arc<AtomicBool>)> {
        let mut b = self.bench.lock().unwrap();
        if let Some(id) = *b {
            if self.cancels.lock().unwrap().contains_key(&id) {
                return Err(Error::Invalid("a benchmark is already running; wait for it to finish or stop it first".into()));
            }
        }
        let (id, flag) = self.start();
        *b = Some(id);
        drop(b);
        self.bench_changed(true);
        Ok((id, flag))
    }
    /// The benchmark job running now, if any.
    pub fn bench_active(&self) -> Option<u64> {
        let id = (*self.bench.lock().unwrap())?;
        self.cancels.lock().unwrap().contains_key(&id).then_some(id)
    }
    /// Jobs started and not yet finished.
    pub fn active(&self) -> usize {
        self.cancels.lock().unwrap().len()
    }
}

#[derive(Serialize, Clone)]
pub(crate) struct JobProgress<T: Serialize + Clone> {
    pub(crate) job: u64,
    pub(crate) kind: &'static str,
    pub(crate) data: T,
}

#[derive(Serialize, Clone)]
struct JobDone {
    job: u64,
    kind: &'static str,
    ok: bool,
    message: String,
    /// e.g. the result id of a benchmark.
    value: Option<String>,
}

pub(crate) fn emit_done(app: &AppHandle, job: u64, kind: &'static str, r: std::result::Result<Option<String>, Error>) {
    let (ok, message, value) = match r {
        Ok(v) => (true, "done".to_string(), v),
        Err(e) => (false, e.to_string(), None),
    };
    let _ = app.emit("job://done", JobDone { job, kind, ok, message, value });
}

/// The benchmark running now, so the Benchmarks page can follow it again after navigating away.
#[tauri::command]
pub fn bench_active(state: State<'_, AppState>) -> Option<u64> {
    state.jobs.bench_active()
}

#[tauri::command]
pub fn job_cancel(state: State<'_, AppState>, job: u64) -> bool {
    match state.jobs.cancels.lock().unwrap().get(&job) {
        Some(f) => {
            f.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

/// Whether a job is still under way: a window that was reloaded missed the event that ends it.
#[tauri::command]
pub fn job_running(state: State<'_, AppState>, job: u64) -> bool {
    state.jobs.cancels.lock().unwrap().contains_key(&job)
}

#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    home: String,
    os: Os,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION").into(), home: state.store.root.display().to_string(), os: Os::current() }
}

#[tauri::command]
pub async fn hardware() -> Result<HardwareInfo> {
    tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum HardwareRequest {
    Read { programs: bool },
    Review { query: hardware::check::Query },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum HardwareResponse {
    Reading(hardware::check::Reading),
    Report(hardware::check::Report),
}

/// Only Read samples local resources. Changing a target or baseline reuses supplied
/// numbers without re-reading the host. Process inspection requires explicit opt-in.
#[tauri::command]
pub async fn hardware_check(request: HardwareRequest) -> Result<HardwareResponse> {
    match request {
        HardwareRequest::Review { query } => hardware::check::review(&query).map(HardwareResponse::Report),
        HardwareRequest::Read { programs } => tokio::task::spawn_blocking(move || {
            let programs = programs.then(|| anvil_core::preflight::check(&[]));
            let power = anvil_core::machine::detect().power;
            HardwareResponse::Reading(hardware::check::reading(&hardware::detect(), &power, programs))
        })
        .await
        .map_err(|e| Error::Other(e.to_string())),
    }
}

#[derive(Serialize)]
pub struct HardwareAdvice {
    pub details: anvil_core::machine::MachineDetails,
    pub suggestions: Vec<anvil_core::advisor::Suggestion>,
    /// (name, bytes) of the largest model the advice was computed for.
    pub largest_model: Option<(String, u64)>,
}

/// Memory modules, board and power state, plus the upgrade advisor's suggestions (issue #19).
#[tauri::command]
pub async fn hardware_advice(state: State<'_, AppState>) -> Result<HardwareAdvice> {
    let settings = state.store.settings()?;
    let files = library_files_async(&state, &settings).await;
    let (hw, details) = tokio::task::spawn_blocking(|| (hardware::detect_cached(), anvil_core::machine::detect()))
        .await
        .map_err(|e| Error::Other(e.to_string()))?;
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let largest_model = anvil_core::storage::service::largest_models(&files, 1).into_iter().next().map(|m| (m.name, m.bytes));
    let suggestions = anvil_core::advisor::advise(&anvil_core::advisor::AdvisorInput {
        hw: &hw,
        details: &details,
        vram_bytes: budget.vram_bytes,
        ram_bytes: budget.ram_bytes,
        largest_model: largest_model.clone(),
    });
    Ok(HardwareAdvice { details, suggestions, largest_model })
}

/// Servers that answer: the ports from Settings, Ollama's address, every engine Anvil started
/// (on whatever port the start guard gave it) and the extra endpoints, in one sweep.
#[tauri::command]
pub async fn engines_detect(state: State<'_, AppState>) -> Result<Vec<EngineStatus>> {
    crate::engine_extras::sweep(&state).await
}

#[derive(Serialize)]
pub struct EngineInstall {
    installation: Installation,
    plan: InstallPlan,
}

#[tauri::command(async)]
pub fn engines_installed(state: State<'_, AppState>) -> Vec<EngineInstall> {
    let dir = state.store.engines_dir();
    [EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama, EngineKind::Strata]
        .into_iter()
        .map(|k| EngineInstall { installation: install::find_installation(k, &dir), plan: install::install_plan(k, Os::current()) })
        .collect()
}

/// Install a llama.cpp build next to the others: the newest of the channel, which becomes the one
/// in use, or the build named `keep`, which is only kept (`builds::keep_install`).
pub(crate) async fn install_llamacpp(app: &AppHandle, job: u64, engines_dir: PathBuf, channel: install::LlamaCppChannel, keep: Option<&str>, throttle: &anvil_core::downloads::Throttle, cancel: Arc<AtomicBool>) -> Result<Option<String>> {
    let progress = |msg: String| {
        let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: msg });
    };
    let releases = match keep {
        Some(tag) => {
            progress(format!("Reading llama.cpp {tag}"));
            vec![install::release_by_tag(install::LLAMACPP_REPO, tag).await?]
        }
        None => {
            progress(format!("Reading the latest {} llama.cpp release", if channel == install::LlamaCppChannel::Nightly { "nightly" } else { "stable" }));
            install::llamacpp_releases(channel).await?
        }
    };
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    // An NVIDIA card or driver too old for CUDA 13 gets the CUDA 12 build.
    let cuda_limit = crate::versions_run::cuda_limit(&hw);
    let arch = std::env::consts::ARCH;
    let (release, pick) = install::first_installable(&releases, Os::current(), hw.primary_gpu_vendor(), arch, cuda_limit).ok_or_else(|| {
        let tag = releases.first().map(|r| r.tag.as_str()).unwrap_or("the latest release");
        Error::Other(install::no_llamacpp_build_message(tag, Os::current(), arch))
    })?;
    // Already here (kept earlier, or switched away from): use it instead of downloading it again.
    if keep.is_none() && builds::list_builds(&engines_dir, &[]).iter().any(|b| b.id == release.tag) {
        builds::set_active(&engines_dir, &[], &release.tag)?;
        progress(format!("llama.cpp {} was already on this computer; it is the build Anvil starts now", release.tag));
        return Ok(Some(release.tag));
    }
    let need = pick.main.size + pick.extra.iter().map(|a| a.size).sum::<u64>();
    install::check_room(&engines_dir, need)?;
    // Side by side (#9): each build gets its own folder and the previous ones stay for rollback.
    let staging = anvil_core::engines::builds::staging_dir(&engines_dir, &release.tag)?;
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;
    // A failed or cancelled install must not leave hundreds of MB behind in staging.
    let r = download_llamacpp_into(&staging, &pick, &release.tag, &engines_dir, keep.is_some(), throttle, &cancel, &progress).await;
    let _ = std::fs::remove_dir_all(&staging);
    r?;
    progress(format!("Installed llama.cpp {} (earlier builds are kept; switch back on the Engines page)", release.tag));
    Ok(Some(release.tag))
}

#[allow(clippy::too_many_arguments)]
async fn download_llamacpp_into(
    staging: &std::path::Path,
    pick: &install::LlamaCppAssets,
    tag: &str,
    engines_dir: &std::path::Path,
    keep: bool,
    throttle: &anvil_core::downloads::Throttle,
    cancel: &AtomicBool,
    progress: &impl Fn(String),
) -> Result<()> {
    let mut extras = Vec::new();
    for (i, asset) in std::iter::once(&pick.main).chain(pick.extra.iter()).enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Other("cancelled".into()));
        }
        let bytes = install::fetch_asset(asset, Some(throttle), cancel, progress).await?;
        // Size and GitHub's SHA-256 digest; a file with no digest is refused.
        for line in install::verify_asset(asset, &bytes, None)? {
            progress(line);
        }
        let zip_path = staging.join(&asset.name);
        std::fs::write(&zip_path, &bytes)?;
        progress(format!("Extracting {}", asset.name));
        // The CUDA runtime archives unpack on their own and their files go next to the server.
        let dest = if i == 0 { staging.to_path_buf() } else { staging.join(format!("extra-{i}")) };
        install::extract_archive(&zip_path, &dest)?;
        std::fs::remove_file(&zip_path)?;
        if i > 0 {
            extras.push(dest);
        }
    }
    // The server sits at the top of the Windows zips but inside a folder in the macOS/Linux
    // tarballs; that folder becomes engines/llamacpp/<tag>, next to the earlier builds (#9).
    let bin_dir = install::find_binary_dir(staging, "llama-server")
        .ok_or_else(|| Error::Other(format!("llama-server not found in the {tag} archive")))?;
    // The Linux CUDA builds load libcudart and libcublas from their own folder ($ORIGIN rpath).
    for dir in extras {
        install::move_files_flat(&dir, &bin_dir)?;
    }
    if keep {
        builds::keep_install(engines_dir, &builds::build_folders(), install::which("llama-server").is_some(), &bin_dir, tag)?;
    } else {
        builds::finish_install(engines_dir, &bin_dir, tag)?;
    }
    Ok(())
}

/// Strata: download its official installer script from the latest release, verify it against
/// the release's SHA-256 sums, then run it (it installs per user and needs no admin rights).
async fn install_strata(app: &AppHandle, job: u64, engines_dir: PathBuf) -> Result<Option<String>> {
    let progress = |msg: String| {
        let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: msg });
    };
    progress("Downloading Strata's installer from its latest release".into());
    let (script, tag) = install::fetch_strata_installer(&engines_dir.join("strata-installer"), Os::current()).await?;
    progress(format!("Checksum verified ({tag}); running {}", script.display()));
    let script2 = script.clone();
    let out = tokio::task::spawn_blocking(move || {
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("powershell");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]).arg(&script2);
            c
        } else {
            let mut c = std::process::Command::new("bash");
            c.arg(&script2);
            c
        };
        // No console window flashing up for the length of the install (07-9).
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
        cmd.output()
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))??;
    for line in String::from_utf8_lossy(&out.stdout).lines().rev().take(15).collect::<Vec<_>>().into_iter().rev() {
        progress(line.to_string());
    }
    if !out.status.success() {
        return Err(Error::Other(format!(
            "the Strata installer exited with {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("")
        )));
    }
    // The user asked for the newest: stop starting an older version chosen before.
    anvil_core::engines::kept::clear_active(&engines_dir, EngineKind::Strata)?;
    progress(format!("Installed Strata {tag}"));
    Ok(Some(tag))
}

/// Install an engine. llama.cpp is downloaded and extracted by Anvil; the others run the
/// official installer command shown in the plan (winget/brew), or fail with the page to open.
#[tauri::command]
pub fn engine_install(app: AppHandle, state: State<'_, AppState>, kind: EngineKind) -> Result<u64> {
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let engines_dir = state.store.engines_dir();
    let channel = state.store.settings().map(|s| s.llamacpp_channel).unwrap_or_default();
    let throttle = state.downloads.throttle();
    tauri::async_runtime::spawn(async move {
        let _turn = crate::versions_run::turn(&app, job).await;
        let r = if kind == EngineKind::LlamaCpp {
            install_llamacpp(&app, job, engines_dir, channel, None, &throttle, cancel).await
        } else if kind == EngineKind::MlxLm {
            // Per user with uv, pipx, Homebrew or pip --user; Update runs the matching upgrade.
            crate::mlx_run::install(&app, job, engines_dir).await
        } else if kind == EngineKind::Strata {
            install_strata(&app, job, engines_dir).await
        } else {
            let plan = install::install_plan(kind, Os::current());
            match plan.command {
                Some(cmd) => {
                    let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: format!("Running: {}", cmd.join(" ")) });
                    tokio::task::spawn_blocking(move || {
                        let mut c = std::process::Command::new(&cmd[0]);
                        c.args(&cmd[1..]);
                        #[cfg(windows)]
                        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
                        let out = c.output()?;
                        if out.status.success() {
                            Ok(None)
                        } else {
                            Err(Error::Other(format!(
                                "{} exited with {}: {}",
                                cmd[0],
                                out.status,
                                String::from_utf8_lossy(&out.stdout).lines().last().unwrap_or("")
                            )))
                        }
                    })
                    .await
                    .map_err(|e| Error::Other(e.to_string()))
                    .and_then(|r| r)
                }
                None => Err(Error::Other(format!("Install {} from {}", kind.display_name(), plan.official_url))),
            }
        };
        jobs.finish(job);
        emit_done(&app, job, "install", r);
    });
    Ok(job)
}

fn strata_models_blocking(exe: &str) -> Result<Vec<anvil_core::engines::strata::StrataModel>> {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(["models", "list", "--json"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| Error::Other(format!("could not run strata: {e}")))?;
    anvil_core::engines::strata::parse_models_list(&String::from_utf8_lossy(&out.stdout))
}

/// How a start is carried out beyond its profile.
#[derive(Default, Clone)]
pub struct StartOpts {
    /// Stop the run Anvil started that is in the way (another model on the port, the same
    /// profile with other settings), then start.
    pub replace: bool,
    /// LM Studio: the `lms load` arguments to use instead of the profile's own (a model loaded
    /// from the models drawer keeps LM Studio's own context unless one is given).
    pub lms_load_args: Option<Vec<String>>,
    /// llama.cpp: start a server of its own instead of loading into the router (benchmarks).
    pub own_server: bool,
}

/// A run key as people read it, for messages.
fn run_label(key: &str) -> String {
    if anvil_core::profiles::is_quick_run_key(key) { "This quick launch".into() } else { format!("Profile \"{key}\"") }
}

/// Start `profile` through the start guard (`crate::engine_guard`, decision table in
/// `anvil_core::engines::start_guard`): reuse what already serves it, load into the LM Studio
/// server that runs, stop Anvil's run in the way when asked, or start on the port the guard
/// picked. A refusal comes back as the error, in plain words, and nothing is spawned for it.
/// The decision and the spawn happen under `start_lock`; LM Studio's slow `lms load` runs after
/// it is released, with the run key and the model claimed so a second press waits.
pub(crate) async fn resolve_and_start(app: &AppHandle, state: &State<'_, AppState>, profile: &Profile, opts: StartOpts) -> Result<StartedEngine> {
    // llama.cpp: the router first (`router_run`), unless this start gets a server of its own.
    let mut own_server_note = None;
    if profile.engine == EngineKind::LlamaCpp {
        if profile.name == anvil_core::engines::router::ROUTER_KEY {
            let base = crate::router_run::ensure_router(app, state).await?;
            return Ok(StartedEngine { launch_id: None, profile: profile.name.clone(), engine: EngineKind::LlamaCpp, base_url: base, pid: None, command: vec![], not_applied: vec![], reused: true, note: None, differs: vec![] });
        }
        match crate::router_run::try_start(app, state, profile, opts.own_server).await? {
            crate::router_run::Routed::Started(started) => return Ok(started),
            crate::router_run::Routed::OwnServer(why) if !why.is_empty() => {
                own_server_note = Some(format!("Started on a server of its own, not in the llama.cpp router: {why}."));
            }
            crate::router_run::Routed::OwnServer(_) => {}
        }
    }
    let started = start_own(app, state, profile, opts).await?;
    Ok(match own_server_note {
        Some(n) => StartedEngine { note: Some(match started.note { Some(a) => format!("{a} {n}"), None => n }), ..started },
        None => started,
    })
}

/// Start `profile` on a server of its own (every engine but a llama.cpp profile in the router).
async fn start_own(app: &AppHandle, state: &State<'_, AppState>, profile: &Profile, opts: StartOpts) -> Result<StartedEngine> {
    let running = state.running.clone();
    let turn = running.start_lock.lock().await;
    let profile = engine_guard::keyed(profile, &running.records());
    let key = profile.name.clone();
    if running.is_starting(&key) {
        return Err(Error::Other(format!("{} is already starting; wait for it to answer", run_label(&key))));
    }
    let g = engine_guard::decide(state, engine_guard::request(&profile, opts.replace)).await?;
    let (port, note) = match g.decision {
        StartDecision::Refuse { reason, .. } => return Err(Error::Other(reason)),
        StartDecision::Reuse { base_url, owner, note } => {
            let mut started = running.reused(profile.engine, &base_url, owner.as_deref(), note);
            drop(turn);
            if profile.engine == EngineKind::LmStudio && !anvil_core::profiles::is_quick_launch(&profile.name) && !profile.model.trim().is_empty() {
                lmstudio_loaded_differences(state, &profile, &base_url, &mut started).await;
            }
            return Ok(started);
        }
        StartDecision::Load { base_url, note, .. } => {
            // A server that runs without the model: load it there. Only LM Studio gets here
            // from a start (Ollama loads a model on its first request).
            if profile.engine != EngineKind::LmStudio {
                return Ok(running.reused(profile.engine, &base_url, None, note));
            }
            let port = start_guard::port_of(&base_url).unwrap_or(1234);
            let claim = running.claim(&lms_claims(&profile))?;
            drop(turn);
            return lms_run(app, state, profile, port, false, opts.lms_load_args, Some(note), claim).await;
        }
        StartDecision::Replace { stop, port, note } => {
            let out = stop_run(app, state, &stop).await?;
            log::info!("replace {stop}: {}", out.message);
            (port, Some(note))
        }
        StartDecision::Start { port, note } => (port, note),
    };
    let mut profile = profile;
    profile.port = Some(port);
    if profile.engine == EngineKind::LmStudio {
        let claim = running.claim(&lms_claims(&profile))?;
        drop(turn);
        return lms_run(app, state, profile, port, true, opts.lms_load_args, note, claim).await;
    }
    let claim = running.claim(std::slice::from_ref(&key))?;
    let (exe, model_path) = resolve_start(state, &profile)?;
    let (app2, run2) = (app.clone(), running.clone());
    let started = tokio::task::spawn_blocking(move || {
        let _claim = claim;
        run2.start(&app2, &profile, &exe, model_path.as_deref())
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))??;
    drop(turn);
    Ok(StartedEngine { note, ..started })
}

/// LM Studio already had the profile's model loaded: say which of its settings differ from the
/// profile (from `/api/v1/models`), in place of the guard's general sentence, so the start can
/// offer "Reload with this profile". The decision itself stays the guard's: nothing is loaded.
async fn lmstudio_loaded_differences(state: &AppState, profile: &Profile, base_url: &str, started: &mut StartedEngine) {
    let base = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let client = detect::loopback_client(std::time::Duration::from_secs(3));
    let key = crate::engine_extras::key_for(state, base);
    let Some(models) = crate::engine_settings::get_json(&client, &format!("{base}/api/v1/models"), key.as_deref()).await else { return };
    let Some(differs) = anvil_core::engines::effective::lmstudio_differences(&models, profile) else { return };
    let mut note = started.note.take().unwrap_or_default().replace(start_guard::LOADED_WITH_OTHER_SETTINGS, "");
    if !differs.is_empty() {
        note.push_str(&format!(" It was loaded with other settings ({}). Reload with this profile to apply them.", differs.join("; ")));
    }
    started.note = Some(note);
    started.differs = differs;
}

/// What an LM Studio start claims: its run key, and the model (two runs loading the same model
/// at once would load a second copy, `key:2`).
pub(crate) fn lms_claims(profile: &Profile) -> Vec<String> {
    let mut v = vec![profile.name.clone()];
    if !profile.model.trim().is_empty() {
        v.push(format!("load:{}", start_guard::short_model(&profile.model)));
    }
    v
}

/// LM Studio: start its server (when it was not running) and load the model, off the async
/// runtime (a load can take minutes). The load goes through LM Studio's REST API, or `lms load`
/// with `load_args` (else the profile's own) when only that can apply the profile or the
/// server has no REST load (`effective::lmstudio_load_via`).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn lms_run(app: &AppHandle, state: &State<'_, AppState>, profile: Profile, port: u16, start_server: bool, load_args: Option<Vec<String>>, note: Option<String>, claim: Claim) -> Result<StartedEngine> {
    let (exe, _) = resolve_start(state, &profile)?;
    let identifier = (!anvil_core::profiles::is_quick_launch(&profile.name)).then(|| profile.name.clone());
    let via = anvil_core::engines::effective::lmstudio_load_via(&profile, load_args.unwrap_or_else(|| profile.lms_load_args()));
    let api_key = crate::engine_extras::key_for(state, &start_guard::local_url(port));
    let load = crate::engines_run::LmsLoad { via, identifier, api_key };
    let (app, running) = (app.clone(), state.running.clone());
    let started = tokio::task::spawn_blocking(move || {
        let _claim = claim;
        running.lms_start(&app, &profile, &exe, port, start_server, load)
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))??;
    // The guard's note first (loaded into a running server, ...), then what LM Studio applied.
    let note = match (note, started.note.clone()) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.or(b),
    };
    Ok(StartedEngine { note, ..started })
}

/// What Stop did, in plain words.
#[derive(Serialize)]
pub struct StopOutcome {
    /// Anvil held a run under that key and stopped it.
    pub stopped: bool,
    pub message: String,
}

/// Stop a run Anvil started: end its process (TERM, then KILL) and wait for its port; for LM
/// Studio, unload the models Anvil loaded and stop the server only when Anvil started it. Then
/// look again and say what still answers there.
pub(crate) async fn stop_run(app: &AppHandle, state: &AppState, key: &str) -> Result<StopOutcome> {
    stop_run_matching(app, state, key, None).await
}

async fn stop_run_matching(app: &AppHandle, state: &AppState, key: &str, launch_id: Option<String>) -> Result<StopOutcome> {
    let running = state.running.clone();
    let k = key.to_string();
    let rec = tokio::task::spawn_blocking(move || running.stop_matching(&k, launch_id.as_deref())).await.map_err(|e| Error::Other(e.to_string()))??;
    let Some(rec) = rec else {
        return Ok(StopOutcome { stopped: false, message: format!("Anvil holds no run named {key}, so nothing was stopped.") });
    };
    let name = rec.engine.display_name();
    let port = start_guard::port_of(&rec.base_url);
    let at = port.map(|p| format!(" on :{p}")).unwrap_or_default();
    let mut said: Vec<String> = Vec::new();
    if rec.engine == EngineKind::LlamaCpp && rec.pid.is_none() {
        // A profile loaded into the llama.cpp router: unload it, the router keeps running.
        for id in &rec.loaded {
            match crate::router_run::unload(state, &rec.base_url, id).await {
                Ok(()) => said.push(format!("Unloaded \"{id}\" from the llama.cpp router{at}; the router keeps running.")),
                Err(e) => said.push(format!("\"{id}\" could not be unloaded from the llama.cpp router{at} ({e}).")),
            }
        }
        let message = said.join(" ");
        state.running.note(app, key, message.clone());
        return Ok(StopOutcome { stopped: true, message });
    }
    if key == anvil_core::engines::router::ROUTER_KEY {
        // Every model in the router ended with it.
        crate::router_run::stop_routed_runs(state, &rec.base_url);
        said.push("Every model in it was unloaded with it.".into());
    }
    if rec.engine == EngineKind::LmStudio {
        let exe = install::find_installation(EngineKind::LmStudio, &state.store.engines_dir()).path;
        let mut problems = Vec::new();
        let mut unloaded = Vec::new();
        for id in &rec.loaded {
            let r = match &exe {
                Some(exe) => {
                    let (running, app, exe, key, args) = (state.running.clone(), app.clone(), exe.clone(), key.to_string(), anvil_core::engines::model_ops::lms_unload_args(id));
                    tokio::task::spawn_blocking(move || running.run_for(&app, &key, &exe, &args)).await.map_err(|e| Error::Other(e.to_string())).and_then(|r| r)
                }
                None => Err(Error::Other("lms is not installed".into())),
            };
            match r {
                Ok(()) => unloaded.push(start_guard::short_model(id)),
                Err(e) => problems.push(format!("{} could not be unloaded ({e})", start_guard::short_model(id))),
            }
        }
        if !unloaded.is_empty() {
            said.push(format!("Unloaded {} from LM Studio.", unloaded.join(", ")));
        }
        said.extend(problems);
        if rec.server_started {
            if let Some(exe) = &exe {
                let (running, app, exe, key) = (state.running.clone(), app.clone(), exe.clone(), key.to_string());
                let r = tokio::task::spawn_blocking(move || running.run_for(&app, &key, &exe, &["server".into(), "stop".into()])).await.map_err(|e| Error::Other(e.to_string())).and_then(|r| r);
                said.push(match r {
                    Ok(()) => format!("Stopped LM Studio's server{at} (Anvil had started it)."),
                    Err(e) => format!("LM Studio's server{at} could not be stopped ({e})."),
                });
            }
        } else {
            said.push(format!("LM Studio's server{at} was running before Anvil used it, so it keeps running."));
        }
    } else {
        said.push(if key == anvil_core::engines::router::ROUTER_KEY {
            format!("Stopped the llama.cpp router{at}.")
        } else if anvil_core::profiles::is_quick_run_key(key) {
            format!("Stopped {name}{at}.")
        } else {
            format!("Stopped profile \"{key}\" ({name}{at}).")
        });
        if let Some(p) = port {
            if !engine_guard::wait_port_free(p, std::time::Duration::from_secs(10)).await {
                said.push(format!(":{p} has not been let go yet."));
            }
        }
    }
    // Look again: what still answers there.
    if let Some(p) = port {
        let url = start_guard::local_url(p);
        let client = detect::loopback_client(std::time::Duration::from_secs(3));
        if let Ok(Some(s)) = detect::probe_url(&client, &url, crate::engine_extras::key_for(state, &url).as_deref()).await {
            let models = start_guard::loaded_chat(&s).into_iter().map(start_guard::short_model).collect::<Vec<_>>();
            let what = if models.is_empty() { "no model loaded".to_string() } else { models.join(", ") };
            said.push(format!("{} still answers on :{p} with {what}.", s.kind.display_name()));
        }
    }
    let message = said.join(" ");
    state.running.note(app, key, message.clone());
    Ok(StopOutcome { stopped: true, message })
}

/// The executable and the model file or run config a profile starts with.
pub(crate) fn resolve_start(state: &State<'_, AppState>, profile: &Profile) -> Result<(String, Option<String>)> {
    let dir = state.store.engines_dir();
    let inst = install::find_installation(profile.engine, &dir);
    let exe = inst
        .path
        .ok_or_else(|| Error::Other(format!("{} is not installed", profile.engine.display_name())))?;
    let model_path = match profile.engine {
        EngineKind::LlamaCpp if !Path::new(&profile.model).is_file() => {
            // Resolve a file name against the scanned library.
            let settings = state.store.settings()?;
            library_files(state, &settings).into_iter().find(|f| f.file_name == profile.model).map(|f| f.path)
        }
        EngineKind::Strata => {
            let models = strata_models_blocking(&exe)?;
            let m = models
                .into_iter()
                .find(|m| m.id == profile.model || m.config == profile.model)
                .ok_or_else(|| Error::Invalid(format!("Strata has no model '{}'", profile.model)))?;
            if !m.runnable {
                return Err(Error::Invalid(m.note.unwrap_or_else(|| "Strata cannot run this model".into())));
            }
            Some(m.config)
        }
        _ => None,
    };
    Ok((exe, model_path))
}

/// Start a profile. `replace`: stop the run Anvil started that is in the way first (the
/// "Replace" or "Restart to apply" button after a refusal).
#[tauri::command]
pub async fn engine_start(app: AppHandle, state: State<'_, AppState>, profile: Profile, replace: Option<bool>) -> Result<StartedEngine> {
    resolve_and_start(&app, &state, &profile, StartOpts { replace: replace.unwrap_or(false), ..Default::default() }).await
}

#[derive(Deserialize)]
pub struct LaunchRequest {
    pub engine: EngineKind,
    /// Model to serve: a GGUF path or library file name (llama.cpp), a Strata model id, an LM
    /// Studio model key (optional), or nothing (Ollama).
    pub model: Option<String>,
    /// A port the user chose; `None` lets the start guard use the engine's default, or the next
    /// free port when that one is taken.
    pub port: Option<u16>,
    pub context: Option<u64>,
    pub parallel: Option<u32>,
    /// Stop the run Anvil started that is in the way first.
    #[serde(default)]
    pub replace: bool,
}

/// Launch an engine without saving a profile ("quick launch" from an engine card).
#[tauri::command]
pub async fn engine_launch(app: AppHandle, state: State<'_, AppState>, req: LaunchRequest) -> Result<StartedEngine> {
    // A port the user typed means a server of its own (the router has one URL for everything).
    let own_server = req.port.is_some();
    let profile = quick_profile(&state, req.engine, req.model, req.port, req.context, req.parallel);
    resolve_and_start(&app, &state, &profile, StartOpts { replace: req.replace, own_server, ..Default::default() }).await
}

#[derive(Deserialize)]
pub struct PreflightRequest {
    pub engine: EngineKind,
    pub model: Option<String>,
    pub port: Option<u16>,
    /// A saved or edited profile to check instead of a quick launch (its port wins over `port`
    /// only when `port` is not given).
    pub profile: Option<Profile>,
    #[serde(default)]
    pub replace: bool,
    /// llama.cpp: the start gets a server of its own (benchmarks), so the router is not asked.
    #[serde(default)]
    pub own_server: bool,
}

/// What a start would do, without doing it: start (on which port, and why that one), reuse a
/// server that already serves the model, load into a running server, or refuse (who holds the
/// port, and a free one to use instead). Shown before a launch and after a refused one.
#[tauri::command]
pub async fn engine_preflight(state: State<'_, AppState>, req: PreflightRequest) -> Result<engine_guard::Preflight> {
    let mut profile = match req.profile {
        Some(p) => p,
        None => quick_profile(&state, req.engine, req.model, None, None, None),
    };
    if req.port.is_some() {
        profile.port = req.port;
    }
    if req.port.is_none() && !req.replace && !req.own_server {
        if let Some(decision) = crate::router_run::plan(&state, &profile).await.map(|p| p.decision) {
            let port = match &decision {
                StartDecision::Start { port, .. } => *port,
                StartDecision::Load { base_url, .. } => start_guard::port_of(base_url).unwrap_or(9931),
                _ => 9931,
            };
            return Ok(engine_guard::Preflight { message: decision.message().map(str::to_string), decision, examined_port: port, default_port: port, key: profile.name.clone() });
        }
    }
    engine_guard::preflight(&state, &profile, req.replace).await
}

/// The unsaved profile a quick launch runs (also used to preview its command): Auto slots and
/// GPU layers, so the engine sizes them (llama.cpp's --fit), and thinking left to the engine and
/// the model (`anvil_core::profiles::quick_profile`). A llama.cpp model file with no context
/// given starts at 32K when the model allows more and 32K fits in GPU memory, else Auto
/// (`anvil_core::profiles::cap_quick_launch_context`). The port is what the user chose, or
/// `None` for the start guard to pick.
pub fn quick_profile(state: &AppState, engine: EngineKind, model: Option<String>, port: Option<u16>, context: Option<u64>, parallel: Option<u32>) -> Profile {
    let mut p = anvil_core::profiles::quick_profile(engine, model, port, context, parallel);
    anvil_core::profiles::cap_quick_launch_context(&mut p, || quick_launch_budget(state.store.settings().ok().and_then(|s| s.unified_gpu_share)));
    p
}

/// The memory budget quick launches are sized against, detected at most once a minute: the
/// preview, the guard and the start all build the same profile, and hardware detection runs
/// nvidia-smi or reads the registry.
pub(crate) fn quick_launch_budget(share: Option<f64>) -> fit::MemoryBudget {
    static CACHE: Mutex<Option<(std::time::Instant, Option<f64>, fit::MemoryBudget)>> = Mutex::new(None);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, s, budget)) = cache.as_ref() {
        if *s == share && at.elapsed() < std::time::Duration::from_secs(60) {
            return budget.clone();
        }
    }
    let budget = fit::memory_budget(&hardware::detect_cached(), share);
    *cache = Some((std::time::Instant::now(), share, budget.clone()));
    budget
}

#[tauri::command]
pub fn engine_logs(state: State<'_, AppState>, profile: String) -> Vec<String> {
    state.running.logs(&profile)
}

#[tauri::command]
pub async fn strata_models(state: State<'_, AppState>) -> Result<Vec<anvil_core::engines::strata::StrataModel>> {
    let inst = install::find_installation(EngineKind::Strata, &state.store.engines_dir());
    let exe = inst.path.ok_or_else(|| Error::Other("Strata is not installed".into()))?;
    tokio::task::spawn_blocking(move || strata_models_blocking(&exe)).await.map_err(|e| Error::Other(e.to_string()))?
}

#[derive(Serialize)]
pub struct CatalogEntry {
    info: anvil_core::engines::catalog::EngineInfo,
    installation: Installation,
    plan: InstallPlan,
    /// Rank for this machine (1 = best), and why.
    rank: Option<usize>,
    reason: Option<String>,
}

/// Engine cards: catalog info, install state and the recommendation for this machine.
#[tauri::command]
pub async fn engine_catalog(state: State<'_, AppState>) -> Result<Vec<CatalogEntry>> {
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let recs = anvil_core::engines::catalog::recommend(Os::current(), hw.primary_gpu_vendor());
    let dir = state.store.engines_dir();
    // MLX-LM's plan depends on what this Mac has (uv, pipx, Homebrew, Python); the check runs
    // `python --version`, so it stays off the async runtime.
    let mlx_dir = dir.clone();
    let mlx_plan = tokio::task::spawn_blocking(move || {
        if Os::current() != Os::Macos {
            return install::install_plan_here(EngineKind::MlxLm);
        }
        // Match the same installation method as Update, which may differ from a fresh install.
        let (command, mut plan, installed) = crate::mlx_run::command_here(&mlx_dir);
        if installed.is_some() {
            plan.summary = if command.is_some() {
                "Upgrade MLX-LM using the package manager that installed it.".into()
            } else {
                "Anvil could not identify the install method. Update MLX-LM the way you installed it.".into()
            };
            plan.command = command;
            plan.manual = None;
        }
        plan
    }).await.map_err(|e| Error::Other(e.to_string()))?;
    Ok(anvil_core::engines::catalog::catalog()
        .into_iter()
        .map(|info| {
            let pos = recs.iter().position(|r| r.kind == info.kind);
            CatalogEntry {
                installation: install::find_installation(info.kind, &dir),
                plan: if info.kind == EngineKind::MlxLm { mlx_plan.clone() } else { install::install_plan(info.kind, Os::current()) },
                rank: pos.map(|p| p + 1),
                reason: pos.map(|p| recs[p].reason.clone()),
                info,
            }
        })
        .collect())
}

#[derive(Serialize)]
pub struct SuggestedEntry {
    model: anvil_core::library::catalog::SuggestedModel,
    fit: anvil_core::library::catalog::FitLabel,
    /// Already somewhere in the library or an engine's folder.
    downloaded: bool,
}

#[tauri::command]
pub async fn suggested_models(state: State<'_, AppState>) -> Result<Vec<SuggestedEntry>> {
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let settings = state.store.settings()?;
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let files = library_files(&state, &settings);
    Ok(anvil_core::library::catalog::suggested()
        .into_iter()
        .map(|m| SuggestedEntry {
            fit: anvil_core::library::catalog::fit_label(m.bytes, budget.vram_bytes, budget.ram_bytes),
            downloaded: files.iter().any(|f| f.file_name.eq_ignore_ascii_case(&m.file)),
            model: m,
        })
        .collect())
}

/// Stop a run Anvil started (`profile` is its run key) and say what was done and what still
/// answers on its port.
#[tauri::command]
pub async fn engine_stop(app: AppHandle, state: State<'_, AppState>, profile: String) -> Result<StopOutcome> {
    stop_run(&app, &state, &profile).await
}

/// The Dashboard never falls back to stopping by name. A launch ID is mandatory.
#[tauri::command]
pub async fn engine_stop_confirmed(app: AppHandle, state: State<'_, AppState>, profile: String, launch_id: String) -> Result<StopOutcome> {
    let _claim = state.running.claim(std::slice::from_ref(&profile))?;
    stop_run_matching(&app, &state, &profile, Some(launch_id)).await
}

#[tauri::command]
pub fn engines_started(state: State<'_, AppState>) -> Vec<StartedEngine> {
    state.running.list()
}

pub(crate) fn library_files(state: &State<'_, AppState>, settings: &Settings) -> Vec<scan::LibraryFile> {
    library_files_in(&state.store, settings)
}

/// `library_files` for a store (from a blocking thread).
pub(crate) fn library_files_in(store: &anvil_core::store::Store, settings: &Settings) -> Vec<scan::LibraryFile> {
    library_files_at(&store.models_dir(), &settings.model_dirs)
}

/// [`library_files`] on a blocking thread, so a slow or network models folder does not hold a
/// runtime worker the poll and chat streams also use.
pub(crate) async fn library_files_async(state: &State<'_, AppState>, settings: &Settings) -> Vec<scan::LibraryFile> {
    let models = state.store.models_dir();
    let extra = settings.model_dirs.clone();
    tokio::task::spawn_blocking(move || library_files_at(&models, &extra)).await.unwrap_or_default()
}

fn library_files_at(models_dir: &std::path::Path, model_dirs: &[String]) -> Vec<scan::LibraryFile> {
    let mut dirs = scan::default_model_dirs(models_dir);
    dirs.extend(model_dirs.iter().map(PathBuf::from).filter(|p| p.is_dir()));
    dirs.sort();
    dirs.dedup();
    let mut files: Vec<_> = dirs.iter().flat_map(|d| scan::scan_dir(d)).collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.dedup_by(|a, b| a.path == b.path);
    files
}

#[tauri::command]
pub async fn library_scan(state: State<'_, AppState>) -> Result<Vec<scan::LibraryFile>> {
    let settings = state.store.settings()?;
    let files = library_files_async(&state, &settings).await;
    // One row per file on disk: a model hard-linked into LM Studio is listed once, with the
    // other path in `also_at`, so the list and its total do not count it twice.
    let preferred = [state.store.models_dir()];
    Ok(tokio::task::spawn_blocking(move || scan::dedupe_links(files, &preferred, anvil_core::library::adopt::is_same_file))
        .await
        .map_err(|e| Error::Other(e.to_string()))?)
}

/// The review is independent of the normal scanner and never follows model links.
#[tauri::command]
pub async fn model_maintenance(state: State<'_, AppState>, root: Option<String>) -> Result<anvil_core::library::maintenance::Review> {
    let home = state.store.root.clone();
    let queue = if root.is_some() {
        state.downloads.list().into_iter().map(|item| (PathBuf::from(item.dest), item.state)).collect()
    } else {
        Vec::new()
    };
    tokio::task::spawn_blocking(move || anvil_core::library::maintenance::review(&home, root.as_deref(), &queue))
        .await
        .map_err(|_| Error::Other("Could not complete the folder check.".into()))?
}

#[tauri::command]
pub async fn gguf_info(path: String) -> Result<gguf::GgufInfo> {
    tokio::task::spawn_blocking(move || gguf::read_gguf_header(Path::new(&path)))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
}

#[tauri::command]
pub async fn fit_estimate(state: State<'_, AppState>, path: String, context: u64, cache_type: String) -> Result<Option<fit::FitEstimate>> {
    let share = state.store.settings()?.unified_gpu_share;
    // Used GPU memory belongs to other programs only while no engine of Anvil's holds a model.
    let count_used_vram = state.running.list().is_empty();
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let info = gguf::read_gguf_header(p)?;
        let size = scan::model_bytes(p)?;
        // The vision projector Anvil loads beside it (`Profile::with_auto_mmproj`) counts too.
        let mmproj = anvil_core::profiles::mmproj_beside(&path).and_then(|m| std::fs::metadata(m).ok()).map_or(0, |m| m.len());
        // Hybrid attention, sliding windows, unified memory and several GPUs: see anvil-core's fit.rs.
        Ok(fit::library_estimate(&info, size, mmproj, context, &cache_type, &hardware::detect_cached(), share, count_used_vram))
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

/// Make a library file visible to an engine that reads a models folder (LM Studio).
#[tauri::command(async)]
pub fn model_expose(path: String, engine: EngineKind, allow_copy: bool) -> Result<link::LinkMode> {
    let src = PathBuf::from(&path);
    let file = src.file_name().ok_or_else(|| Error::Invalid("not a file path".into()))?;
    match engine {
        EngineKind::LmStudio => {
            let home = dirs_home()?;
            let repo = src.parent().and_then(|p| p.file_name()).map(|s| s.to_os_string()).unwrap_or_else(|| "anvil".into());
            let publisher = src
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.file_name())
                .map(|s| s.to_os_string())
                .unwrap_or_else(|| "anvil".into());
            let dst_dir = home.join(".lmstudio").join("models").join(publisher).join(repo);
            let mode = link::expose(&src, &dst_dir.join(file), allow_copy)?;
            // A split model needs every part beside the first, and a vision model its projector.
            let mut extra: Vec<PathBuf> = scan::model_parts(&src).into_iter().filter(|p| p != &src).collect();
            if let Some(dir) = src.parent() {
                extra.extend(std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| {
                    p.file_name().is_some_and(|n| scan::is_projector_name(&n.to_string_lossy()))
                }));
            }
            for part in extra {
                if let Some(name) = part.file_name() {
                    link::expose(&part, &dst_dir.join(name), allow_copy)?;
                }
            }
            Ok(mode)
        }
        EngineKind::LlamaCpp => Ok(link::LinkMode::Existing),
        other => Err(Error::Invalid(format!("{} keeps models in its own store; import from its app", other.display_name()))),
    }
}

fn dirs_home() -> Result<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| Error::Other("no home folder".into()))
}

#[tauri::command]
pub async fn hf_search(query: String) -> Result<Vec<hf::HfModel>> {
    hf::search(&query, 30, None).await
}

#[tauri::command]
pub async fn hf_files(repo: String) -> Result<Vec<hf::HfFile>> {
    hf::list_files(&repo, None).await
}


#[tauri::command(async)]
pub fn profiles_list(state: State<'_, AppState>) -> Result<Vec<Profile>> {
    state.store.profiles()
}

#[tauri::command]
pub async fn profile_save(state: State<'_, AppState>, profile: Profile) -> Result<()> {
    state.store.save_profile(&profile)?;
    if profile.engine == EngineKind::LlamaCpp {
        // An unsaved start of this profile no longer wins over what was just saved.
        crate::router_run::forget_unsaved(&profile.name);
        crate::router_run::refresh(&state).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn profile_delete(app: AppHandle, state: State<'_, AppState>, name: String) -> Result<()> {
    state.store.delete_profile(&name)?;
    // Its model in the llama.cpp router goes with it (the preset section is removed below).
    crate::router_run::forget_unsaved(&name);
    if state.running.live_record(&name).is_some_and(|r| r.is_routed()) {
        let _ = stop_run(&app, &state, &name).await;
    }
    crate::router_run::refresh(&state).await;
    Ok(())
}

#[tauri::command]
pub fn profile_validate(profile: Profile) -> Vec<String> {
    profile.validate()
}

#[tauri::command]
pub fn suites() -> Vec<suite::Suite> {
    suite::suites()
}

#[derive(Deserialize)]
pub struct BenchRequest {
    pub base_url: String,
    pub model: String,
    pub suite: String,
    pub engine: EngineKind,
    pub engine_version: Option<String>,
    /// When set, its thinking and temperature are applied and it is stored with the result.
    pub profile: Option<Profile>,
    /// Used when no profile is given: "off", "on" or "default".
    pub thinking: Option<String>,
}

#[tauri::command]
pub fn bench_run(app: AppHandle, state: State<'_, AppState>, req: BenchRequest) -> Result<u64> {
    let suite = suite::suite(&req.suite).ok_or_else(|| Error::Invalid(format!("unknown suite {}", req.suite)))?;
    let (overrides, thinking) = match &req.profile {
        Some(p) => (p.request_overrides(), format!("{:?}", p.thinking).to_lowercase()),
        None => {
            let t = req.thinking.clone().unwrap_or_else(|| "off".into());
            (anvil_core::chat::thinking_overrides(&t, false), t)
        }
    };
    let endpoint_key = crate::engine_extras::key_for(&state, &req.base_url);
    let (job, cancel) = state.jobs.start_bench()?;
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.ok().map(|h| h.summary());
        let cfg = RunConfig {
            base_url: req.base_url,
            model: req.model,
            api_key: endpoint_key,
            suite,
            overrides,
            thinking,
            engine: req.engine,
            engine_version: req.engine_version,
            profile: req.profile,
            hardware: hw,
            warmup: true,
        };
        let app2 = app.clone();
        let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| {
            let _ = app2.emit("job://progress", JobProgress { job, kind: "bench", data: p });
        });
        let r = runner::run_with(cfg, runner::RunOptions { gpu_sampling: true, ..Default::default() }, cancel, on_progress).await.and_then(|res| {
            store.save_result(&res)?;
            Ok(Some(res.id))
        });
        jobs.finish(job);
        emit_done(&app, job, "bench", r);
    });
    Ok(job)
}

/// Review an intended change against local saved measurements.
#[tauri::command(async)]
pub fn change_check(
    state: State<'_, AppState>,
    baseline: anvil_core::bench::change::Selection,
    repeat: Option<anvil_core::bench::change::Selection>,
    intent: anvil_core::bench::change::Intent,
    limits: anvil_core::bench::targets::Targets,
) -> Result<anvil_core::bench::change::Check> {
    anvil_core::bench::change::from_selection(&state.store, baseline, repeat, intent, limits)
}

/// Compare explicit trial groups without creating artificial repeat links.
#[tauri::command(async)]
pub fn trial_study(
    state: State<'_, AppState>,
    before: Vec<String>,
    after: Vec<String>,
) -> Result<anvil_core::bench::study::Study> {
    anvil_core::bench::study::from_store(&state.store, &before, &after)
}

/// Check a saved local speed run without contacting an engine.
#[tauri::command(async)]
pub fn performance_targets(
    state: State<'_, AppState>,
    id: String,
    targets: anvil_core::bench::targets::Targets,
) -> Result<anvil_core::bench::targets::TargetReport> {
    anvil_core::bench::targets::from_store(&state.store, &id, targets)
}

/// Check the turn budget offline for the selected local multi-agent trials.
#[tauri::command(async)]
pub fn agent_capacity(
    state: State<'_, AppState>,
    ids: Vec<String>,
    limits: anvil_core::bench::capacity::Limits,
) -> Result<anvil_core::bench::capacity::Capacity> {
    anvil_core::bench::capacity::from_store(&state.store, &ids, limits)
}

/// Every result without its bulk (`BenchResult::slim`), for lists such as Home's; open one with
/// `results_list` for the per-request detail.
#[tauri::command(async)]
pub fn results_summaries(state: State<'_, AppState>) -> Result<Vec<BenchResult>> {
    Ok(state.store.results()?.into_iter().map(BenchResult::slim).collect())
}

#[tauri::command(async)]
pub fn results_list(state: State<'_, AppState>) -> Result<Vec<BenchResult>> {
    state.store.results()
}

#[tauri::command]
pub fn result_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    state.store.delete_result(&id)
}

/// Markdown for one result, or a comparison when `compare_to` is given.
#[tauri::command(async)]
pub fn result_markdown(state: State<'_, AppState>, id: String, compare_to: Option<String>) -> Result<String> {
    let all = state.store.results()?;
    let find = |x: &str| all.iter().find(|r| r.id == x).cloned().ok_or_else(|| Error::Invalid(format!("no result {x}")));
    let a = find(&id)?;
    Ok(match compare_to {
        Some(b) => report::compare_markdown(&a, &find(&b)?),
        None => report::to_markdown(&a),
    })
}

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> Result<Settings> {
    state.store.settings()
}

#[tauri::command]
pub fn settings_save(app: AppHandle, state: State<'_, AppState>, settings: Settings) -> Result<()> {
    state.store.save_settings(&settings)?;
    builds::set_build_folders(&settings.llamacpp_build_folders);
    state.running.set_keep(settings.keep_engines_running);
    state.downloads.apply_settings(&app, settings.downloads.clone());
    Ok(())
}

#[derive(Serialize)]
pub struct ShareInfo {
    /// This build carries a submit key (official releases do; builds from source usually not).
    available: bool,
    enabled: bool,
    community_url: String,
}

#[tauri::command]
pub fn share_info(state: State<'_, AppState>) -> Result<ShareInfo> {
    let s = state.store.settings()?;
    Ok(ShareInfo { available: anvil_core::share::SUBMIT_KEY.is_some(), enabled: s.share_results, community_url: s.community_url })
}

/// The install id for sharing, made and saved on first use.
fn share_install_id(state: &AppState, settings: &mut anvil_core::store::Settings) -> Result<String> {
    if let Some(i) = settings.install_id.clone() {
        return Ok(i);
    }
    let i = anvil_core::share::new_install_id();
    settings.install_id = Some(i.clone());
    state.store.save_settings(settings)?;
    Ok(i)
}

fn saved_result(state: &AppState, id: &str) -> Result<anvil_core::bench::BenchResult> {
    state.store.results()?.into_iter().find(|r| r.id == id).ok_or_else(|| Error::Invalid(format!("no result {id}")))
}

/// Exactly what Share would send for a saved result, without sending it (the share dialog).
/// `model` is the public model name the user chose instead of the recorded one.
#[tauri::command]
pub fn result_share_preview(state: State<'_, AppState>, id: String, model: Option<String>) -> Result<anvil_core::share::Submission> {
    let mut settings = state.store.settings()?;
    let install_id = share_install_id(&state, &mut settings)?;
    let sub = anvil_core::share::build_submission(&saved_result(&state, &id)?, &install_id)?;
    match model {
        Some(m) => anvil_core::share::with_model_name(sub, &m),
        None => Ok(sub),
    }
}

/// Share one saved result. Requires the setting to be on and a build with a submit key. The
/// result remembers that it was shared, so the Shared badge and Withdraw survive a restart.
#[tauri::command]
pub async fn result_share(state: State<'_, AppState>, id: String, model: Option<String>) -> Result<anvil_core::share::SubmitOutcome> {
    let key = anvil_core::share::SUBMIT_KEY
        .ok_or_else(|| Error::Other("this build cannot share results (no submit key); official releases can".into()))?;
    let mut settings = state.store.settings()?;
    if !settings.share_results {
        return Err(Error::Invalid("turn on result sharing in Settings first".into()));
    }
    let install_id = share_install_id(&state, &mut settings)?;
    let mut result = saved_result(&state, &id)?;
    let mut sub = anvil_core::share::build_submission(&result, &install_id)?;
    if let Some(m) = model {
        sub = anvil_core::share::with_model_name(sub, &m)?;
    }
    let out = anvil_core::share::submit(&settings.community_url, &sub, key).await?;
    result.shared = Some(anvil_core::share::ShareRecord { at: chrono::Utc::now().to_rfc3339(), server_id: out.id.clone(), model: sub.model.clone() });
    state.store.save_result(&result)?;
    Ok(out)
}

/// Withdraw a shared result: the server hides it, and the result forgets it was shared.
#[tauri::command]
pub async fn result_withdraw(state: State<'_, AppState>, id: String) -> Result<String> {
    let key = anvil_core::share::SUBMIT_KEY
        .ok_or_else(|| Error::Other("this build cannot reach the community server (no submit key); official releases can".into()))?;
    let settings = state.store.settings()?;
    let install_id = settings.install_id.clone().ok_or_else(|| Error::Invalid("this install has not shared anything".into()))?;
    let mut result = saved_result(&state, &id)?;
    let status = anvil_core::share::withdraw(&settings.community_url, &install_id, &id, key).await?;
    result.shared = None;
    state.store.save_result(&result)?;
    Ok(status)
}

/// Put a card online behind a short link. Its own button and its own explanation, so it does not
/// need the results-sharing setting; builds without a submit key cannot do it.
#[tauri::command]
pub async fn card_link_make(state: State<'_, AppState>, card: String, title: String) -> Result<anvil_core::share::CardLink> {
    let key = anvil_core::share::SUBMIT_KEY
        .ok_or_else(|| Error::Other("this build cannot make short links (no submit key); official releases can".into()))?;
    let mut settings = state.store.settings()?;
    let install_id = share_install_id(&state, &mut settings)?;
    let link = anvil_core::share::make_card_link(&settings.community_url, &install_id, &card, &title, key).await?;
    state.store.add_card_link(link.clone())?;
    Ok(link)
}

/// The cards this install put online, newest first.
#[tauri::command]
pub fn card_links(state: State<'_, AppState>) -> Result<Vec<anvil_core::share::CardLink>> {
    state.store.card_links()
}

/// Delete a card from its server, then forget it.
#[tauri::command]
pub async fn card_link_delete(state: State<'_, AppState>, url: String) -> Result<()> {
    let key = anvil_core::share::SUBMIT_KEY
        .ok_or_else(|| Error::Other("this build cannot delete short links (no submit key); official releases can".into()))?;
    let install_id = state.store.settings()?.install_id.ok_or_else(|| Error::Invalid("this install has not put a card online".into()))?;
    let link = state.store.card_links()?.into_iter().find(|l| l.url == url).ok_or_else(|| Error::Invalid(format!("no card link {url}")))?;
    anvil_core::share::delete_card_link(&link, &install_id, key).await?;
    state.store.remove_card_link(&url)
}

#[tauri::command]
pub async fn community_results(
    state: State<'_, AppState>,
    model: Option<String>,
    filters: Option<std::collections::BTreeMap<String, String>>,
) -> Result<Vec<serde_json::Value>> {
    // Filters are hints: a server older than them ignores them, so the page filters again.
    let url = state.store.settings()?.community_url;
    let filters: Vec<(String, String)> = filters.unwrap_or_default().into_iter().collect();
    anvil_core::share::community_filtered(&url, model.as_deref(), 200, &filters).await
}

/// Look up an engine's display name from the catalog.
pub(crate) fn engine_name(kind: EngineKind) -> String {
    anvil_core::engines::catalog::catalog()
        .into_iter()
        .find(|e| e.kind == kind)
        .map(|e| e.name)
        .unwrap_or_else(|| kind.display_name().to_string())
}

// ─── Engine health monitoring (Feature 3: Multi-engine Dashboard) ───

#[derive(Serialize, Clone)]
pub struct EngineHealthInfo {
    pub kind: String,
    pub name: String,
    pub base_url: String,
    pub running: bool,
    pub version: Option<String>,
    pub response_time_ms: Option<f64>,
    pub model_loaded: Option<String>,
    pub context_length: Option<u64>,
}

/// Ping each detected engine and collect health info (response time, loaded model).
#[tauri::command]
pub async fn engine_health(state: State<'_, AppState>) -> Result<Vec<EngineHealthInfo>> {
    let settings = state.store.settings()?;
    let mut found = crate::engine_extras::detect_keyed(&state, &settings.ports).await;

    // Also probe extra endpoints.
    let client = detect::client(std::time::Duration::from_secs(3));
    for url in &settings.extra_endpoints {
        if let Ok(Some(s)) = detect::probe_url(&client, url, crate::engine_extras::key_for(&state, url).as_deref()).await {
            found.push(s);
        }
    }

    let mut results = Vec::new();
    for status in found {
        let name = engine_name(status.kind);
        let response_time_ms = if status.running {
            // Ping the engine's API to measure response time.
            match tokio::time::timeout(
                std::time::Duration::from_secs(3),
                {
                    let mut rq = client.get(format!("{}/v1/models", status.base_url));
                    if let Some(k) = crate::engine_extras::key_for(&state, &status.base_url) {
                        rq = rq.bearer_auth(k);
                    }
                    rq.send()
                },
            )
            .await
            {
                Ok(Ok(resp)) if resp.status().is_success() => Some(0.0), // got a response = healthy
                _ => None,
            }
        } else {
            None
        };

        let model_loaded = status.models.iter()
            .find(|m| m.loaded && !m.embedding)
            .map(|m| m.id.clone());

        // Look up context length for the loaded model.
        let context_length = if let Some(ref mid) = model_loaded {
            status.models.iter()
                .find(|m| &m.id == mid)
                .and_then(|m| m.context_length)
        } else {
            None
        };

        results.push(EngineHealthInfo {
            kind: status.kind.display_name().to_string(),
            name,
            base_url: status.base_url,
            running: status.running,
            version: status.version,
            response_time_ms,
            model_loaded,
            context_length,
        });
    }

    Ok(results)
}

#[derive(Serialize, Clone)]
struct ChatDelta {
    job: u64,
    content: String,
    reasoning: String,
}

/// Models stored more than once across the library and engine folders.
#[tauri::command]
pub async fn library_duplicates(state: State<'_, AppState>) -> Result<Vec<anvil_core::library::shared::DuplicateGroup>> {
    let settings = state.store.settings()?;
    let groups = anvil_core::library::shared::find_duplicates(&library_files(&state, &settings));
    // Copies adopted with a hard link are one file, not a duplicate (#13).
    Ok(anvil_core::library::shared::collapse_linked(groups, |a, b| anvil_core::library::adopt::is_same_file(Path::new(a), Path::new(b))))
}

/// Replace `duplicate` with a hard link to `keep` after checking both are byte-identical
/// (SHA-256). Takes a while for large files.
#[tauri::command]
pub async fn library_dedupe(keep: String, duplicate: String) -> Result<link::LinkMode> {
    tokio::task::spawn_blocking(move || anvil_core::library::shared::dedupe_into_links(Path::new(&keep), Path::new(&duplicate)))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
}

#[derive(Serialize)]
pub struct LinkOutcome {
    source: String,
    target: String,
    mode: Option<link::LinkMode>,
    error: Option<String>,
}

/// Link every model in the Anvil library into LM Studio's folder (llama.cpp reads the library
/// directly; Ollama and Strata import into their own stores).
#[tauri::command]
pub async fn library_link_all(state: State<'_, AppState>) -> Result<Vec<LinkOutcome>> {
    let settings = state.store.settings()?;
    let files = library_files(&state, &settings);
    let lm = dirs_home()?.join(".lmstudio").join("models");
    let plan = anvil_core::library::shared::link_plan(&files, &state.store.models_dir(), &lm);
    Ok(tokio::task::spawn_blocking(move || anvil_core::library::shared::apply_links(&plan))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
        .into_iter()
        .map(|(t, r)| LinkOutcome {
            source: t.source,
            target: t.target,
            mode: r.as_ref().ok().copied(),
            error: r.err(),
        })
        .collect())
}

#[tauri::command]
pub async fn hf_model_info(repo: String) -> Result<hf::HfModelInfo> {
    hf::model_info(&repo, None).await
}

// ---- Benchmarks: run types, capability probes, comparisons, llmbench files ----

use anvil_core::bench::{llmbench, modes, probes, repeat, snapshot};

#[tauri::command]
pub fn bench_run_types() -> Vec<modes::RunType> {
    modes::run_types()
}

/// Start any run type (suite, thinking-pair, parallel-sweep, quality, multi-agent) as a job.
/// The job's done value lists the saved result ids, comma-separated.
#[tauri::command]
pub fn bench_run_typed(app: AppHandle, state: State<'_, AppState>, req: modes::TypedRequest) -> Result<u64> {
    start_typed_job(app, &state, req, None)
}

async fn repeat_setup(state: &AppState, id: &str) -> Result<(BenchResult, repeat::Preview)> {
    let baseline = state.store.result(id)?;
    let recipe = repeat::recipe(&baseline)?;
    let engines = crate::engine_extras::local_sweep(state).await?;
    let mut targets = repeat::targets(&baseline, &engines);
    let client = detect::loopback_client(std::time::Duration::from_secs(3));
    for target in &mut targets {
        let key = crate::engine_extras::key_for(state, &target.base_url);
        if let Some(s) = snapshot::read(&client, &target.base_url, target.engine, &target.model, key.as_deref()).await {
            target.observe(s);
        }
    }
    Ok((baseline, repeat::Preview { recipe, targets }))
}

/// Read-only discovery. No warmup, inference, engine launch or model load.
#[tauri::command]
pub async fn bench_repeat_preview(state: State<'_, AppState>, id: String) -> Result<repeat::Preview> {
    Ok(repeat_setup(&state, &id).await?.1)
}

#[tauri::command]
pub async fn bench_repeat_start(app: AppHandle, state: State<'_, AppState>, id: String, target: repeat::Target) -> Result<u64> {
    let (baseline, preview) = repeat_setup(&state, &id).await?;
    let req = repeat::request(&baseline, &target, &preview.targets)?;
    start_typed_job(app, &state, req, Some(baseline))
}

fn start_typed_job(app: AppHandle, state: &AppState, req: modes::TypedRequest, baseline: Option<BenchResult>) -> Result<u64> {
    // Fail fast on a bad request instead of inside the job.
    modes::base_config(&req, None)?;
    let mut req = req;
    if req.api_key.as_deref().map(str::is_empty).unwrap_or(true) {
        req.api_key = crate::engine_extras::key_for(state, &req.base_url);
    }
    let (job, cancel) = state.jobs.start_bench()?;
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.ok().map(|h| h.summary());
        let app2 = app.clone();
        let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| {
            let _ = app2.emit("job://progress", JobProgress { job, kind: "bench", data: p });
        });
        let r = modes::run_typed(req, hw, cancel, on_progress).await.and_then(|mut results| {
            if let Some(original) = &baseline {
                repeat::link(original, &mut results);
            }
            let mut ids = Vec::new();
            for res in &results {
                store.save_result(res)?;
                ids.push(res.id.clone());
            }
            Ok(Some(ids.join(",")))
        });
        jobs.finish(job);
        emit_done(&app, job, "bench", r);
    });
    Ok(job)
}

/// Probe an engine's capabilities (schema, parallel gain, thinking honoured) as a job.
#[tauri::command]
pub fn capability_probe(app: AppHandle, state: State<'_, AppState>, req: probes::ProbeConfig) -> Result<u64> {
    let mut req = req;
    if req.api_key.as_deref().map(str::is_empty).unwrap_or(true) {
        req.api_key = crate::engine_extras::key_for(&state, &req.base_url);
    }
    let (job, cancel) = state.jobs.start_bench()?;
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let app2 = app.clone();
        let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| {
            let _ = app2.emit("job://progress", JobProgress { job, kind: "bench", data: p });
        });
        let r = probes::probe(req, cancel, on_progress).await.and_then(|rep| {
            store.save_capability(&rep)?;
            // Bench job values are result IDs. A model ID could open an unrelated report.
            Ok(None)
        });
        jobs.finish(job);
        emit_done(&app, job, "bench", r);
    });
    Ok(job)
}

#[tauri::command]
pub fn capabilities_list(state: State<'_, AppState>) -> Result<Vec<probes::CapabilityReport>> {
    state.store.capabilities()
}

/// Line two results up, or refuse when their thinking (requested or observed) differs.
#[tauri::command]
pub fn result_compare(state: State<'_, AppState>, a: String, b: String) -> Result<report::Comparison> {
    let all = state.store.results()?;
    let find = |x: &str| all.iter().find(|r| r.id == x).cloned().ok_or_else(|| Error::Invalid(format!("no result {x}")));
    Ok(report::compare(&find(&a)?, &find(&b)?))
}

/// Import an llmbench-result/2 file's text; the result is saved and returned.
#[tauri::command]
pub fn result_import_llmbench(state: State<'_, AppState>, text: String) -> Result<BenchResult> {
    let r = llmbench::import(&text)?;
    state.store.save_result(&r)?;
    Ok(r)
}

/// A result as llmbench-result/2 JSON text.
#[tauri::command]
pub fn result_export_llmbench(state: State<'_, AppState>, id: String) -> Result<String> {
    let all = state.store.results()?;
    let r = all.iter().find(|r| r.id == id).ok_or_else(|| Error::Invalid(format!("no result {id}")))?;
    Ok(serde_json::to_string_pretty(&llmbench::export(r))?)
}

// ─── llama.cpp builds side by side, engine updates and engine status (#8, #9) ───

use anvil_core::engines::builds::{self, LlamaCppBuild};
use anvil_core::engines::runstate::{self, EngineRun};

/// Every llama.cpp build: Anvil's own (side by side under the engines folder) and external ones.
#[tauri::command(async)]
pub fn llamacpp_builds(state: State<'_, AppState>) -> Vec<LlamaCppBuild> {
    builds::list_builds(&state.store.engines_dir(), &builds::build_folders())
}

/// Switch the llama.cpp build Anvil launches (rollback or roll forward).
#[tauri::command]
pub fn llamacpp_set_active(state: State<'_, AppState>, id: String) -> Result<LlamaCppBuild> {
    builds::set_active(&state.store.engines_dir(), &builds::build_folders(), &id)
}

/// Remove an Anvil-installed llama.cpp build (never the active one, never an external one).
#[tauri::command]
pub fn llamacpp_remove_build(state: State<'_, AppState>, id: String) -> Result<()> {
    crate::versions_run::refuse_running(&state, &builds::llamacpp_dir(&state.store.engines_dir()).join(&id))?;
    builds::remove_build(&state.store.engines_dir(), &id)
}

/// Run `exe args` and return stdout plus stderr, or `None` when it fails or takes too long.
pub(crate) fn run_version(exe: &str, args: &[&str], timeout: std::time::Duration) -> Option<String> {
    use std::io::Read;
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(std::time::Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut text = String::new();
    child.stdout.take()?.read_to_string(&mut text).ok()?;
    let mut err = String::new();
    if let Some(mut e) = child.stderr.take() {
        let _ = e.read_to_string(&mut err);
    }
    Some(format!("{text}\n{err}"))
}

/// Run the futures concurrently and collect their outputs in order.
pub(crate) async fn futures_join<F>(futs: impl IntoIterator<Item = F>) -> Vec<F::Output>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    let handles: Vec<_> = futs.into_iter().map(tauri::async_runtime::spawn).collect();
    let mut out = Vec::new();
    for h in handles {
        if let Ok(v) = h.await {
            out.push(v);
        }
    }
    out
}

/// Engine status: what Anvil started (running, starting, stopped, crashed with the last log
/// lines) and servers it did not start (external).
#[tauri::command]
pub async fn engine_runs(state: State<'_, AppState>) -> Result<Vec<EngineRun>> {
    let found = crate::engine_extras::sweep(&state).await?;
    Ok(runs_from(&state, &found))
}

pub(crate) fn runs_from(state: &AppState, found: &[EngineStatus]) -> Vec<EngineRun> {
    let records = state.running.records();
    let running = state.running.clone();
    runstate::merge(&records, found, |k| running.logs(k), 20)
}

/// Everything the engine views show, from one detection sweep: the servers that answer, what
/// each engine is doing, what Anvil started and the state of each run. The UI's shared engine
/// state (src/lib/engineStatus.ts) polls this instead of four commands that each probed the
/// ports again.
#[derive(Serialize)]
pub struct EnginesSnapshot {
    pub detected: Vec<EngineStatus>,
    /// `None` when the process list could not be read.
    pub presence: Option<crate::engine_extras::PresenceView>,
    pub started: Vec<StartedEngine>,
    pub runs: Vec<EngineRun>,
}

#[tauri::command]
pub async fn engines_snapshot(state: State<'_, AppState>) -> Result<EnginesSnapshot> {
    let detected = crate::engine_extras::sweep(&state).await?;
    let presence = crate::engine_extras::presence_view(&detected).await.ok();
    let runs = runs_from(&state, &detected);
    Ok(EnginesSnapshot { started: state.running.list(), presence, runs, detected })
}

/// Restart an engine Anvil started (alive, stopped or crashed) with the profile it used, on the
/// same port: it is stopped first and its port let go before the start guard looks.
#[tauri::command]
pub async fn engine_restart(app: AppHandle, state: State<'_, AppState>, key: String) -> Result<StartedEngine> {
    let profile = state
        .running
        .profile_of(&key)
        .ok_or_else(|| Error::Other(format!("Anvil did not start '{key}' in this session; start it from its profile")))?;
    stop_run(&app, &state, &key).await?;
    resolve_and_start(&app, &state, &profile, StartOpts::default()).await
}

// ─── Download queue (#12) ───

use crate::downloads_run::EnqueueRequest;
use anvil_core::downloads::DownloadItem;

#[tauri::command]
pub fn downloads_list(state: State<'_, AppState>) -> Vec<DownloadItem> {
    state.downloads.list()
}

/// Queue a Hugging Face file. Refused when the drive would be left with less than 2 GB free
/// after every queued download on it finishes.
#[tauri::command(async)]
pub fn download_enqueue(app: AppHandle, state: State<'_, AppState>, req: EnqueueRequest) -> Result<DownloadItem> {
    state.downloads.enqueue(&app, req)
}

#[tauri::command]
pub fn download_pause(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.downloads.pause(&app, &id)
}

#[tauri::command]
pub fn download_resume(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.downloads.resume(&app, &id)
}

/// Cancel a download and delete its partial file.
#[tauri::command]
pub fn download_cancel(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.downloads.cancel(&app, &id)
}

/// Remove a finished entry from the list (the file stays in the library).
#[tauri::command]
pub fn download_remove(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    state.downloads.remove(&app, &id)
}

#[tauri::command]
pub fn downloads_clear_finished(app: AppHandle, state: State<'_, AppState>) {
    state.downloads.clear_finished(&app)
}

// ─── Adopt engine model folders into the library (#13) ───

use anvil_core::library::adopt::{self, AdoptCandidate, AdoptMode, AdoptOutcome};

fn adopt_plan_for(state: &State<'_, AppState>) -> Result<Vec<AdoptCandidate>> {
    let settings = state.store.settings()?;
    let files = library_files(state, &settings);
    Ok(adopt::plan(&files, &state.store.models_dir(), adopt::is_same_file, adopt::same_drive))
}

/// Model files in engine folders (LM Studio, C:\ai\models, extra folders) and what adopting each
/// into the library would do. Reads nothing but file names, sizes and file ids.
#[tauri::command]
pub async fn library_adopt_plan(state: State<'_, AppState>) -> Result<Vec<AdoptCandidate>> {
    adopt_plan_for(&state)
}

/// Adopt one file. `link` adds a verified hard link in the library and changes nothing in the
/// engine folder; `move_and_link_back` moves the file into the library and links it back, and
/// needs `confirmed`. The target always comes from a fresh plan, never from the caller.
#[tauri::command]
pub async fn library_adopt(state: State<'_, AppState>, path: String, mode: AdoptMode, confirmed: bool) -> Result<AdoptOutcome> {
    let c = adopt_plan_for(&state)?
        .into_iter()
        .find(|c| c.path == path)
        .ok_or_else(|| Error::Invalid(format!("{path} is not a model file outside the library")))?;
    match c.status {
        adopt::AdoptStatus::Ready | adopt::AdoptStatus::InLibrary => {}
        adopt::AdoptStatus::Conflict => return Err(Error::Invalid(format!("{} already holds a different file; compare them first", c.target))),
        adopt::AdoptStatus::Duplicate => return Err(Error::Invalid("another copy of this file is adopted first; then link this one from Duplicates".into())),
        adopt::AdoptStatus::OtherDrive => return Err(Error::Invalid("this file is on another drive than the library; it stays where it is".into())),
    }
    tokio::task::spawn_blocking(move || adopt::adopt(Path::new(&c.path), Path::new(&c.target), mode, confirmed))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
}

use anvil_core::library::relocate::{self, MoveOutcome, MovePlan};

/// The library as the Models page lists it (hard links folded into `also_at`), and the folders
/// it scans.
async fn library_rows_and_roots(state: &State<'_, AppState>) -> Result<(Vec<scan::LibraryFile>, Vec<PathBuf>)> {
    let settings = state.store.settings()?;
    let files = library_files_async(state, &settings).await;
    let preferred = [state.store.models_dir()];
    let models = state.store.models_dir();
    let extra = settings.model_dirs.clone();
    tokio::task::spawn_blocking(move || {
        let mut roots = scan::default_model_dirs(&models);
        roots.extend(extra.iter().map(PathBuf::from));
        (scan::dedupe_links(files, &preferred, adopt::is_same_file), roots)
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))
}

async fn move_plan_for(state: &State<'_, AppState>, path: &str, dest: &str) -> Result<(MovePlan, String)> {
    let (rows, roots) = library_rows_and_roots(state).await?;
    let file = rows
        .iter()
        .find(|f| f.path == path)
        .cloned()
        .ok_or_else(|| Error::Invalid(format!("{path} is not in the library; rescan it")))?;
    let dest = PathBuf::from(dest.trim());
    let root = file.root.clone();
    tokio::task::spawn_blocking(move || relocate::plan(&file, &rows, &dest, &roots, adopt::same_drive).map(|p| (p, root)))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
}

/// What moving a library model to `dest` would do: its files (all parts, its projector), bytes
/// to write and to free, whether it is a rename on the same drive, and what to warn about.
#[tauri::command]
pub async fn library_move_plan(state: State<'_, AppState>, path: String, dest: String) -> Result<MovePlan> {
    Ok(move_plan_for(&state, &path, &dest).await?.0)
}

/// Move a library model to `dest` as a job (`job://progress` kind "move" with `MoveProgress`;
/// `job://done` carries the `MoveOutcome` as JSON; stop with `job_cancel`). Profiles that use
/// the files are pointed at the new paths, and `dest` joins the scanned folders when it is new.
#[tauri::command]
pub async fn library_move(app: AppHandle, state: State<'_, AppState>, path: String, dest: String) -> Result<u64> {
    let (plan, root) = move_plan_for(&state, &path, &dest).await?;
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let app2 = app.clone();
        let r = tokio::task::spawn_blocking(move || -> Result<MoveOutcome> {
            let mut out = relocate::run(&plan, Path::new(&root), &cancel, &mut |p| {
                let _ = app2.emit("job://progress", JobProgress { job, kind: "move", data: p });
            })?;
            for mut prof in store.profiles().unwrap_or_default() {
                if relocate::rewrite_profile(&mut prof, &out.moved) && store.save_profile(&prof).is_ok() {
                    out.profiles_updated.push(prof.name.clone());
                }
            }
            if plan.adds_folder {
                let dest = plan.dest_root.clone();
                store.update_settings(|s| {
                    if !s.model_dirs.iter().any(|d| relocate::same_path(d, &dest)) {
                        s.model_dirs.push(dest);
                    }
                })?;
                out.folder_added = true;
            }
            Ok(out)
        })
        .await
        .map_err(|e| Error::Other(e.to_string()))
        .and_then(|r| r)
        .and_then(|o| Ok(Some(serde_json::to_string(&o)?)));
        jobs.finish(job);
        emit_done(&app, job, "move", r);
    });
    Ok(job)
}

async fn remove_plan_for(state: &State<'_, AppState>, path: &str) -> Result<(anvil_core::library::remove::RemovePlan, String)> {
    let (rows, _) = library_rows_and_roots(state).await?;
    let file = rows
        .iter()
        .find(|f| f.path == path)
        .cloned()
        .ok_or_else(|| Error::Invalid(format!("{path} is not in the library; rescan it")))?;
    let root = file.root.clone();
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        let mut plan = anvil_core::library::remove::plan(&file, &rows)?;
        for prof in store.profiles().unwrap_or_default() {
            let uses = |v: &str| plan.items.iter().any(|i| relocate::same_path(&i.path, v));
            if uses(&prof.model) || prof.draft_model.as_deref().is_some_and(uses) || prof.mmproj.as_deref().is_some_and(uses) {
                plan.profiles.push(prof.name.clone());
            }
        }
        Ok((plan, root))
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

/// What deleting a library model would do: every file and other name (hard link) it removes,
/// the space that comes back, projectors kept for other models, engines and profiles affected.
#[tauri::command]
pub async fn library_remove_plan(state: State<'_, AppState>, path: String) -> Result<anvil_core::library::remove::RemovePlan> {
    Ok(remove_plan_for(&state, &path).await?.0)
}

/// Delete a library model from disk (the plan is made again here, never trusted from the UI).
#[tauri::command]
pub async fn library_remove(state: State<'_, AppState>, path: String) -> Result<anvil_core::library::remove::RemoveOutcome> {
    let (plan, root) = remove_plan_for(&state, &path).await?;
    let out = tokio::task::spawn_blocking(move || anvil_core::library::remove::run(&plan, Path::new(&root)))
        .await
        .map_err(|e| Error::Other(e.to_string()))??;
    log::info!("deleted {} file(s) of {path}, {} bytes freed, {} failed", out.removed.len(), out.freed_bytes, out.failed.len());
    Ok(out)
}

/// Move an Anvil-installed llama.cpp build to `dest` (`dest/<build>`) as a job (`job://done`
/// kind "move", value = the new folder). `dest` joins the llama.cpp build folders so the build
/// stays listed (as an external build), and the active build stays active.
#[tauri::command]
pub fn llamacpp_move_build(app: AppHandle, state: State<'_, AppState>, id: String, dest: String) -> Result<u64> {
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let r = tokio::task::spawn_blocking(move || -> Result<Option<String>> {
            let dest = PathBuf::from(dest.trim());
            let to = builds::move_build(&store.engines_dir(), &id, &dest, &cancel)?;
            let dest_s = dest.display().to_string();
            let s = store.update_settings(|s| {
                if !s.llamacpp_build_folders.iter().any(|d| relocate::same_path(d, &dest_s)) {
                    s.llamacpp_build_folders.push(dest_s.clone());
                }
            })?;
            builds::set_build_folders(&s.llamacpp_build_folders);
            Ok(Some(to.display().to_string()))
        })
        .await
        .map_err(|e| Error::Other(e.to_string()))
        .and_then(|r| r);
        jobs.finish(job);
        emit_done(&app, job, "move", r);
    });
    Ok(job)
}

static HASH_LOCK: Mutex<()> = Mutex::new(());

/// SHA-256 of a model file, cached in <home>/hashes.json by size and modification time.
#[tauri::command]
pub async fn library_hash(state: State<'_, AppState>, path: String) -> Result<String> {
    let cache_path = state.store.hashes_path();
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        if let Some(h) = adopt::HashCache::load(&cache_path).lookup(p) {
            return Ok(h);
        }
        let mut one = adopt::HashCache::default();
        let h = one.hash(p)?;
        let _guard = HASH_LOCK.lock().unwrap();
        let mut cache = adopt::HashCache::load(&cache_path);
        cache.entries.extend(one.entries);
        cache.save(&cache_path)?;
        Ok(h)
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

// ---------------------------------------------------------------------------------------------
// Integrations and presets: settings for other tools, and recommended profiles.

use anvil_core::integrations::{self, Endpoint, Integration, Tool, ToolInfo, WriteOutcome};
use anvil_core::presets::{self, Guide, Preset, StrataPreset};

#[tauri::command]
pub fn integrations_list() -> Vec<ToolInfo> {
    integrations::tools()
}

#[tauri::command]
pub fn integration_target(endpoint: Endpoint) -> Result<integrations::target::Target> {
    integrations::target::inspect(&endpoint)
}

#[tauri::command]
pub fn integration_render(state: State<'_, AppState>, tool: Tool, endpoint: Endpoint) -> Result<Integration> {
    integrations::target::check_tool(tool, &endpoint)?;
    let has_key = crate::engine_extras::key_for(&state, &endpoint.base_url).is_some();
    Ok(integrations::render_with_stored_key(tool, &endpoint, has_key))
}

/// Inspect only generated variable names. Do not read the current process environment or stored keys.
#[tauri::command]
pub fn integration_environment(tool: Tool, mut endpoint: Endpoint, text: String) -> Result<integrations::environment::Report> {
    endpoint.api_key = None;
    integrations::target::check_tool(tool, &endpoint)?;
    integrations::environment::examine(&integrations::render(tool, &endpoint).env, &text)
}

fn integration_file(state: State<'_, AppState>, tool: Tool, endpoint: Endpoint, file: Option<usize>) -> Result<integrations::GeneratedFile> {
    let rendered = integration_render(state, tool, endpoint)?;
    rendered.files.into_iter().nth(file.unwrap_or(0)).ok_or_else(|| Error::Invalid("this setup has no file to save".into()))
}

/// Regenerate locally to check that the settings still match the displayed snippet.
/// Existing file contents remain in the core. The UI only receives field statuses.
#[tauri::command(async)]
pub fn integration_review(state: State<'_, AppState>, tool: Tool, endpoint: Endpoint, path: String, file: Option<usize>)
    -> Result<(integrations::review::Review, integrations::GeneratedFile)> {
    let generated = integration_file(state, tool, endpoint, file)?;
    let target = integrations::expand_home(path.trim(), &dirs_home()?);
    Ok((integrations::review::inspect(&target, &generated)?, generated))
}

/// A confirmation applies only to a previously reviewed path, generation and file revision.
#[tauri::command(async)]
pub fn integration_write(state: State<'_, AppState>, tool: Tool, endpoint: Endpoint, path: String, file: Option<usize>, revision: String) -> Result<WriteOutcome> {
    let generated = integration_file(state, tool, endpoint, file)?;
    let target = integrations::expand_home(path.trim(), &dirs_home()?);
    integrations::review::apply(&target, &generated, &revision)
}

fn run_strata_json(engines_dir: &Path, args: &[String]) -> Result<String> {
    let inst = install::find_installation(EngineKind::Strata, engines_dir);
    let exe = inst.path.ok_or_else(|| Error::Other("Strata is not installed".into()))?;
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| Error::Other(format!("could not run strata: {e}")))?;
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Strata's own tested setup for a tool (`strata connect <app> --output json`), read-only: Anvil
/// never passes `--write`. `None` when Strata has no setup for this tool.
#[tauri::command]
pub async fn integration_strata(state: State<'_, AppState>, tool: Tool, endpoint: Option<Endpoint>) -> Result<Option<Integration>> {
    let dir = state.store.engines_dir();
    let Some(harness) = integrations::tool_info(tool).strata_harness else {
        return Ok(None);
    };
    let mut args = vec!["connect".to_string(), harness, "--output".into(), "json".into()];
    if let Some(ep) = endpoint.filter(|e| e.engine == EngineKind::Strata) {
        integrations::target::check_tool(tool, &ep)?;
        args.extend(["--url".into(), ep.root(), "--model".into(), ep.model.clone(), "--context".into(), ep.context().to_string()]);
    }
    let text = tokio::task::spawn_blocking(move || run_strata_json(&dir, &args)).await.map_err(|e| Error::Other(e.to_string()))??;
    integrations::parse_strata_connect(tool, &text).map(Some)
}

/// A copy of a GGUF's chat template that tolerates system messages mid-conversation (for Claude
/// Code with Qwen models). Nothing is written: the UI shows it to copy or save.
#[tauri::command]
pub async fn integration_tolerant_template(path: String) -> Result<String> {
    let info = tokio::task::spawn_blocking(move || gguf::read_gguf_header(Path::new(&path)))
        .await
        .map_err(|e| Error::Other(e.to_string()))??;
    let tpl = info
        .metadata
        .get("tokenizer.chat_template")
        .ok_or_else(|| Error::Invalid("this model file has no chat template".into()))?;
    integrations::tolerant_template(tpl).ok_or_else(|| {
        Error::Invalid("this template does not raise on later system messages in the way Anvil can patch (it may not need a fix)".into())
    })
}

#[derive(Serialize)]
pub struct PresetsView {
    presets: Vec<Preset>,
    guides: Vec<Guide>,
}

#[tauri::command]
pub fn presets_list() -> PresetsView {
    PresetsView { presets: presets::presets(), guides: presets::guides() }
}

/// Create (or replace) a profile from a preset through the profile store.
#[tauri::command]
pub fn preset_apply(state: State<'_, AppState>, id: String, model: String, name: Option<String>) -> Result<Profile> {
    let preset = presets::find(&id).ok_or_else(|| Error::Invalid(format!("unknown preset '{id}'")))?;
    let profile = presets::to_profile(&preset, &model, name.as_deref())?;
    state.store.save_profile(&profile)?;
    Ok(profile)
}

/// Strata's saved presets (`strata presets list --output json`), read-only.
#[tauri::command]
pub async fn strata_presets(state: State<'_, AppState>) -> Result<Vec<StrataPreset>> {
    let dir = state.store.engines_dir();
    let args = vec!["presets".to_string(), "list".into(), "--output".into(), "json".into()];
    let text = tokio::task::spawn_blocking(move || run_strata_json(&dir, &args)).await.map_err(|e| Error::Other(e.to_string()))??;
    presets::parse_strata_presets(&text)
}

#[tauri::command]
pub fn feed_read(state: State<'_, AppState>) -> Result<anvil_core::feed::FeedView> {
    anvil_core::feed::read(&state.store.root)
}

#[tauri::command]
pub async fn feed_refresh(state: State<'_, AppState>) -> Result<anvil_core::feed::FeedView> {
    anvil_core::feed::refresh(&state.store.root).await
}

// Model Hub: the curated model list behind the Discover page (see docs/MODEL-HUB.md).

#[derive(Serialize)]
pub struct HubView {
    screen: anvil_core::library::hub::screen::Summary,
    entries: Vec<anvil_core::library::hub::HubEntry>,
    frontier: Vec<anvil_core::library::hub::FrontierModel>,
    /// The frontier model `pct_of_reference` is measured against.
    reference: Option<String>,
    index: anvil_core::library::hub::IndexInfo,
    version: String,
    updated: String,
    vram_bytes: u64,
    /// RAM remaining after the GPU allocation on unified systems.
    ram_bytes: u64,
    unified: bool,
    ram_available_bytes: u64,
}

#[tauri::command]
pub async fn hub_models(state: State<'_, AppState>, filter: Option<anvil_core::library::hub::HubFilter>) -> Result<HubView> {
    use anvil_core::library::hub;
    let filter = filter.unwrap_or_default();
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let data = hub::load(&state.store.root);
    let settings = state.store.settings()?;
    let files = library_files_async(&state, &settings).await;
    let (entries, budget, screen) = hub::screen::for_hardware(&data, &hw, settings.unified_gpu_share, &filter, &files, &state.store.models_dir());
    Ok(HubView {
        screen,
        reference: hub::reference(&data, filter.reference.as_deref()).map(|r| r.id.clone()),
        entries,
        frontier: data.frontier.clone(),
        index: data.index.clone(),
        version: data.version.clone(),
        updated: data.updated.clone(),
        vram_bytes: budget.vram_bytes,
        ram_bytes: budget.ram_bytes,
        unified: budget.unified,
        ram_available_bytes: hw.ram_available_bytes,
    })
}

#[derive(Serialize)]
pub struct HubRefreshInfo {
    version: String,
    updated: String,
    models: usize,
}

#[tauri::command]
pub async fn hub_refresh(state: State<'_, AppState>) -> Result<HubRefreshInfo> {
    use anvil_core::library::hub;
    hub::refresh(&state.store.root, &hub::release_data_url("models.json").await?).await?;
    // Report what the app will actually use: an older remote file never beats newer bundled data.
    let active = hub::load(&state.store.root);
    Ok(HubRefreshInfo { version: active.version, updated: active.updated, models: active.models.len() })
}

// "Your build: what to expect" (Builds page), see docs/BUILDS.md.
#[tauri::command]
pub async fn build_view(state: State<'_, AppState>, tier: Option<String>) -> Result<anvil_core::library::builds::BuildView> {
    use anvil_core::library::{builds, hub};
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let data = builds::bundled();
    let hub_data = hub::load(&state.store.root);
    let mut view = builds::view(&hub_data, &data, &hw, tier.as_deref().filter(|t| !t.is_empty()))
        .ok_or_else(|| Error::Invalid("no build tier matches this machine".into()))?;
    let settings = state.store.settings()?;
    let files = library_files(&state, &settings);
    view.evidence = Some(builds::evidence::prepare(&data, &view.tier, &view.plan));
    for pick in [view.plan.full_gpu.as_mut(), view.plan.offload.as_mut()].into_iter().flatten() {
        let names: Vec<&str> = pick.files.iter().map(String::as_str).collect();
        pick.downloaded = all_parts_present(&names, &files);
    }
    Ok(view)
}

/// Compare weight footprints using only bundled or cached GGUF data.
#[tauri::command(async)]
pub fn build_budget(
    state: State<'_, AppState>,
    baseline: anvil_core::library::builds::PlanBudget,
    machine: anvil_core::library::budget::Machine,
    vision: bool,
    choices: Vec<anvil_core::library::budget::Choice>,
) -> Result<anvil_core::library::budget::Comparison> {
    use anvil_core::library::{budget, hub};
    budget::compare(&hub::load(&state.store.root), baseline, machine, vision, &choices)
}

/// Every file of a quant (all parts of a split model) is in the library. One part alone used
/// to mark a 3-part quant as downloaded.
fn all_parts_present(paths: &[&str], files: &[scan::LibraryFile]) -> bool {
    !paths.is_empty()
        && paths.iter().all(|p| {
            Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).is_some_and(|n| files.iter().any(|f| f.file_name.eq_ignore_ascii_case(&n)))
        })
}

// ─── Storage insights: drives, PCIe links, CPU or chipset lanes, speed tests, advice ───

use anvil_core::storage::{self as storage_core, service as storage_service, speed as storage_speed};

/// Drive detection takes about 2 s (one PowerShell call); keep it for a minute.
static STORAGE_CACHE: Mutex<Option<(std::time::Instant, Vec<storage_core::Drive>)>> = Mutex::new(None);
/// One speed test at a time, so two tests never compete for the same drive.
static SPEED_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn storage_drives(fresh: bool) -> Result<Vec<storage_core::Drive>> {
    if !fresh {
        if let Some((at, d)) = STORAGE_CACHE.lock().unwrap().as_ref() {
            if at.elapsed().as_secs() < 60 {
                return Ok(d.clone());
            }
        }
    }
    let d = tokio::task::spawn_blocking(storage_core::detect).await.map_err(|e| Error::Other(e.to_string()))?;
    *STORAGE_CACHE.lock().unwrap() = Some((std::time::Instant::now(), d.clone()));
    Ok(d)
}

fn speed_history_path(state: &State<'_, AppState>) -> PathBuf {
    state.store.root.join("storage-speed.json")
}

async fn storage_view(state: &State<'_, AppState>, fresh: bool) -> Result<storage_service::StorageView> {
    let drives = storage_drives(fresh).await?;
    let settings = state.store.settings()?;
    let files = library_files(state, &settings);
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
    let (vram, ram) = (budget.vram_bytes, budget.ram_bytes);
    let speeds = storage_speed::load_history(&speed_history_path(state));
    Ok(storage_service::overview(drives, speeds, &state.store.models_dir(), &files, vram, ram))
}

/// Drives with their links and attachment, the latest speed tests, and where to keep models.
#[tauri::command]
pub async fn storage_overview(state: State<'_, AppState>, fresh: Option<bool>) -> Result<storage_service::StorageView> {
    storage_view(&state, fresh.unwrap_or(false)).await
}

/// Time a drive. `read` reads the largest model file on it (read-only, OS cache bypassed);
/// `write` writes a 1 GiB temporary file in the Anvil folder on that drive, reads it back and
/// deletes it, and needs `confirmed` on a hard drive. Returns the updated view.
#[tauri::command]
pub async fn storage_speed_test(state: State<'_, AppState>, drive: String, kind: storage_speed::SpeedKind, confirmed: bool) -> Result<storage_service::StorageView> {
    let _guard = SPEED_LOCK.lock().await;
    let d = storage_drives(false).await?.into_iter().find(|d| d.id == drive).ok_or_else(|| Error::Invalid(format!("no drive {drive}")))?;
    let settings = state.store.settings()?;
    let files = library_files(&state, &settings);
    let home = state.store.root.clone();
    let results = tokio::task::spawn_blocking(move || storage_service::speed_test(&d, kind, &files, &home, confirmed))
        .await
        .map_err(|e| Error::Other(e.to_string()))??;
    let path = speed_history_path(&state);
    let mut hist = storage_speed::load_history(&path);
    for r in results {
        hist = storage_speed::merge(hist, r);
    }
    storage_speed::save_history(&path, &hist)?;
    storage_view(&state, false).await
}

/// A one-line warning for the Models page when downloads land on a slow drive, or None.
#[tauri::command]
pub async fn storage_hint(state: State<'_, AppState>) -> Result<Option<storage_core::advice::Advice>> {
    Ok(storage_service::library_hint(&storage_view(&state, false).await?))
}

// Specialized models: single-job models on the Discover page (see docs/SPECIALIZED.md).

#[derive(Serialize)]
pub struct SpecializedView {
    entries: Vec<anvil_core::library::specialized::SpecializedEntry>,
    categories: Vec<anvil_core::library::specialized::Category>,
    /// Models per category id over the whole list (not just the filtered entries).
    counts: Vec<(String, usize)>,
    version: String,
    updated: String,
    vram_bytes: u64,
    ram_bytes: u64,
}

#[tauri::command]
pub async fn specialized_models(
    state: State<'_, AppState>,
    filter: Option<anvil_core::library::specialized::SpecializedFilter>,
) -> Result<SpecializedView> {
    use anvil_core::library::specialized;
    let filter = filter.unwrap_or_default();
    let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
    let vram = hw.gpus.iter().map(|g| g.vram_total_mb).max().unwrap_or(0) * 1024 * 1024;
    let data = specialized::load(&state.store.root);
    let models_dir = state.store.models_dir();
    let mut entries = specialized::entries(&data, vram, hw.ram_total_bytes, &filter);
    for e in &mut entries {
        for o in &mut e.options {
            // Downloaded when every file already sits where the download queue would put it.
            o.downloaded = specialized::find_option(&data, &e.model.id, &o.label).is_some_and(|(_, d)| {
                d.files.iter().all(|f| {
                    anvil_core::downloads::dest_for(&models_dir, &d.repo, &f.path).is_ok_and(|p| p.exists())
                })
            });
        }
    }
    Ok(SpecializedView {
        counts: specialized::counts(&data),
        categories: data.categories.clone(),
        entries,
        version: data.version.clone(),
        updated: data.updated.clone(),
        vram_bytes: vram,
        ram_bytes: hw.ram_total_bytes,
    })
}

#[derive(Serialize)]
pub struct SpecializedRefreshInfo {
    version: String,
    updated: String,
    models: usize,
}

#[tauri::command]
pub async fn specialized_refresh(state: State<'_, AppState>) -> Result<SpecializedRefreshInfo> {
    use anvil_core::library::specialized;
    specialized::refresh(&state.store.root, &anvil_core::library::hub::release_data_url("specialized.json").await?).await?;
    let active = specialized::load(&state.store.root);
    Ok(SpecializedRefreshInfo { version: active.version, updated: active.updated, models: active.models.len() })
}

// Engines installed from one GitHub release file (KoboldCpp, llamafile, llama-swap).

/// Install an engine whose plan names a `release` repo: download its latest release file for this
/// machine into the Anvil engines folder, next to the versions already there (size and, where
/// published, SHA-256 checked), and switch to it. Progress and completion arrive as `install`
/// job events, like `engine_install`.
#[tauri::command]
pub fn engine_install_release(app: AppHandle, state: State<'_, AppState>, kind: EngineKind) -> Result<u64> {
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let engines_dir = state.store.engines_dir();
    let throttle = state.downloads.throttle();
    tauri::async_runtime::spawn(async move {
        let _turn = crate::versions_run::turn(&app, job).await;
        let r = crate::versions_run::install_release(&app, job, &engines_dir, kind, None, &throttle, &cancel).await.map(Some);
        jobs.finish(job);
        emit_done(&app, job, "install", r);
    });
    Ok(job)
}
// ─── Optimize page: setup optimizer and prompt builder (see docs/OPTIMIZE.md) ───

use anvil_core::optimize as optimize_core;
use anvil_core::prompts as prompts_core;

#[derive(Deserialize)]
pub struct OptimizeRequest {
    goal: optimize_core::Goal,
    engine: EngineKind,
    model: String,
    #[serde(default)]
    model_path: Option<String>,
    #[serde(default)]
    agents: Option<u32>,
    #[serde(default)]
    context: Option<u64>,
    #[serde(default)]
    draft_model: Option<String>,
    #[serde(default)]
    base_url: Option<String>,
}

/// Recommended settings for a goal on this machine, engine and model file. Reads the GGUF header
/// (when a path is given) and the hardware; writes nothing.
#[tauri::command]
pub async fn optimize_setup(state: State<'_, AppState>, req: OptimizeRequest) -> Result<optimize_core::Recommendation> {
    let share = state.store.settings()?.unified_gpu_share;
    tokio::task::spawn_blocking(move || {
        let budget = fit::memory_budget(&hardware::detect_cached(), share);
        let model_facts = match req.model_path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => {
                let path = Path::new(p);
                let info = gguf::read_gguf_header(path)?;
                let weights_bytes = scan::model_bytes(path)?;
                Some(optimize_core::ModelFacts { info, weights_bytes })
            }
            None => None,
        };
        Ok(optimize_core::recommend(&optimize_core::OptimizeInput {
            goal: req.goal,
            engine: req.engine,
            model: req.model,
            model_path: req.model_path,
            agents: req.agents,
            context: req.context,
            budget,
            model_facts,
            draft_model: req.draft_model,
            base_url: req.base_url,
        }))
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

/// Tune llama.cpp settings for a model on this PC (docs/TUNER.md): starts the active
/// llama-server once per candidate, probes it and stops it. Shares the benchmark slot, so no
/// benchmark runs at the same time. Progress arrives as `job://progress` kind "tune"
/// (`tune::driver::TuneProgress`); `job://done` carries the saved report's id.
#[tauri::command]
pub fn tune_run(app: AppHandle, state: State<'_, AppState>, req: anvil_core::tune::TuneRequest) -> Result<u64> {
    use anvil_core::tune::{self, driver, host};
    let (job, cancel) = state.jobs.start_bench()?;
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let app2 = app.clone();
        let r: Result<Option<String>> = async {
            let settings = store.settings()?;
            let builds = anvil_core::engines::builds::list_builds(&store.engines_dir(), &anvil_core::engines::builds::build_folders());
            let active = builds.into_iter().find(|b| b.active).ok_or_else(|| Error::Invalid("no llama.cpp build is installed: install one on the Engines page first".into()))?;
            let exe = std::path::PathBuf::from(&active.server);
            let exe2 = exe.clone();
            let help = tokio::task::spawn_blocking(move || crate::llama_help::read(&exe2)).await.ok().flatten();
            let hw = tokio::task::spawn_blocking(hardware::detect_cached).await.map_err(|e| Error::Other(e.to_string()))?;
            let budget = fit::memory_budget(&hw, settings.unified_gpu_share);
            let req2 = req.clone();
            let help2 = help.clone();
            let cores = hw.cpu_cores;
            let (base, facts) = tokio::task::spawn_blocking(move || tune::prepare(&req2, budget, help2.as_ref(), cores)).await.map_err(|e| Error::Other(e.to_string()))??;
            let names = anvil_core::engines::flags::LlamaNames::from_help(help.as_ref());
            let job_in = driver::TuneJob {
                goal: req.goal,
                base,
                facts,
                max_trials: req.max_trials.unwrap_or(tune::DEFAULT_MAX_TRIALS),
                budget: std::time::Duration::from_secs(u64::from(req.minutes.unwrap_or(20)) * 60),
                engine_version: Some(active.tag.clone()),
                hardware: Some(hw.summary()),
            };
            let runner = host::ProcessHost { exe, names, goal: req.goal, engine_version: Some(active.tag), hardware: Some(hw.summary()), gpu_sampling: true };
            let on_progress: Arc<dyn Fn(driver::TuneProgress) + Send + Sync> = Arc::new(move |p| {
                let _ = app2.emit("job://progress", JobProgress { job, kind: "tune", data: p });
            });
            let report = driver::run(job_in, &runner, cancel, on_progress).await;
            store.save_tune(&report)?;
            Ok(Some(report.id))
        }
        .await;
        jobs.finish(job);
        emit_done(&app, job, "tune", r);
    });
    Ok(job)
}

/// Saved tunes, newest first.
#[tauri::command(async)]
pub fn tune_list(state: State<'_, AppState>) -> Result<Vec<anvil_core::tune::TuneReport>> {
    state.store.tunes()
}

/// One writer at a time for prompts.json.
static PROMPTS_LOCK: Mutex<()> = Mutex::new(());

fn prompts_edit<T>(state: &State<'_, AppState>, f: impl FnOnce(&mut prompts_core::PromptLibrary) -> Result<T>) -> Result<(T, prompts_core::PromptLibrary)> {
    let _guard = PROMPTS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = prompts_core::path(&state.store.root);
    let mut lib = prompts_core::load(&path)?;
    let out = f(&mut lib)?;
    prompts_core::save(&path, &lib)?;
    Ok((out, lib))
}

/// The user's own dropdown options and saved prompts.
#[tauri::command]
pub fn prompts_get(state: State<'_, AppState>) -> Result<prompts_core::PromptLibrary> {
    prompts_core::load(&prompts_core::path(&state.store.root))
}

#[tauri::command]
pub fn prompt_option_add(state: State<'_, AppState>, category: String, value: String) -> Result<prompts_core::PromptLibrary> {
    prompts_edit(&state, |lib| prompts_core::add_option(lib, &category, &value)).map(|(_, lib)| lib)
}

#[tauri::command]
pub fn prompt_option_remove(state: State<'_, AppState>, category: String, value: String) -> Result<prompts_core::PromptLibrary> {
    prompts_edit(&state, |lib| Ok(prompts_core::remove_option(lib, &category, &value))).map(|(_, lib)| lib)
}

/// Keep a prompt. The user folder, the install id and API keys are taken out before it is stored.
#[tauri::command]
pub fn prompt_save(state: State<'_, AppState>, name: String, template: String, markdown: String) -> Result<prompts_core::SavedPrompt> {
    let install_id = state.store.settings()?.install_id.unwrap_or_default();
    let home = dirs_home().ok();
    let now = chrono::Utc::now().to_rfc3339();
    prompts_edit(&state, |lib| Ok(prompts_core::add_saved(lib, &name, &template, &markdown, &now, home.as_deref(), &[install_id.as_str()])))
        .map(|(p, _)| p)
}

#[tauri::command]
pub fn prompt_delete(state: State<'_, AppState>, id: String) -> Result<prompts_core::PromptLibrary> {
    prompts_edit(&state, |lib| Ok(prompts_core::delete_saved(lib, &id))).map(|(_, lib)| lib)
}

/// Heavy programs that would skew a benchmark (games, other model servers, GPU-hungry apps).
/// `engine` is the engine under test, so its own processes are not reported.
#[tauri::command]
pub async fn bench_preflight(engine: Option<EngineKind>) -> Result<anvil_core::preflight::Preflight> {
    let exclude: Vec<&'static str> = match engine {
        Some(EngineKind::LmStudio) => vec!["lm studio", "lms", "llmster", "llama-server"],
        Some(EngineKind::LlamaCpp) => vec!["llama-server", "llama-swap"],
        Some(EngineKind::Ollama) => vec!["ollama"],
        Some(EngineKind::Strata) => vec!["strata", "python"],
        _ => vec![],
    };
    tokio::task::spawn_blocking(move || anvil_core::preflight::check(&exclude))
        .await
        .map_err(|e| Error::Other(e.to_string()))
}

// ─── Newcomer and power-user layer: command preview, import/export, footprint, home ───

use anvil_core::profiles::CommandPreview;
use anvil_core::transfer::{self, Format as BundleFormat, ImportOptions, ImportOutcome, ImportPlan};

#[derive(Serialize)]
pub struct ArgsPreview {
    /// The raw-arguments text split into arguments, or an empty list when it does not parse.
    pub parsed: Vec<String>,
    /// Why the text does not parse ("unclosed double quote"), when it does not.
    pub parse_error: Option<String>,
    pub command: CommandPreview,
}

/// The exact command a profile would start, with `args_text` (the raw-arguments box) split in
/// place of `profile.args` when given. Resolves the installed engine but never starts anything.
#[tauri::command]
pub fn profile_command_preview(state: State<'_, AppState>, mut profile: Profile, args_text: Option<String>) -> ArgsPreview {
    let mut parse_error = None;
    if let Some(text) = args_text {
        match anvil_core::profiles::split_args(&text) {
            Ok(a) => profile.args = a,
            Err(e) => {
                parse_error = Some(e);
                profile.args = vec![];
            }
        }
    }
    let inst = install::find_installation(profile.engine, &state.store.engines_dir());
    let program = inst.path.unwrap_or_else(|| anvil_core::profiles::default_program(profile.engine).to_string());
    // A projector beside the model file goes on the line the way Start passes it (vision on).
    // llama.cpp: flags spelled and checked the way the installed build's --help says, once it
    // has been read (in the background on first use, so the editor never waits for it).
    let help = (profile.engine == EngineKind::LlamaCpp).then(|| crate::llama_help::cached_or_warm(Path::new(&program))).flatten();
    let mut command = profile.with_auto_mmproj(None).command_preview_with(&program, None, help.as_ref());
    // A llama.cpp profile that runs in the router: the same flags, but as a preset of the router.
    if profile.engine == EngineKind::LlamaCpp {
        if let Some((entry, base)) = crate::router_run::editor_entry(&state, &profile, help.as_ref()) {
            command.load_note = Some(anvil_core::engines::router::editor_note(&entry.id));
            // What really runs: the preset section, then the load request (not a llama-server line).
            let steps = anvil_core::engines::router::load_steps(None, &base, &entry.id);
            command.line = format!("{}\n\n{}", anvil_core::engines::router::section_text(&entry), steps.join("\n"));
        }
    }
    ArgsPreview { parsed: profile.args.clone(), parse_error, command }
}

/// Read a pasted llama-server command or llama-swap configuration into profiles. Saves and
/// starts nothing.
#[tauri::command]
pub fn profiles_from_text(text: String) -> Result<anvil_core::command_import::TextImport> {
    anvil_core::command_import::from_text(&text, anvil_core::tools::home_dir().as_deref())
}

#[derive(Serialize)]
pub struct ExportOutcome {
    pub path: String,
    pub text: String,
    pub profiles: usize,
}

/// Write profiles (all, or the named ones) and optionally settings to `<home>/exports/`.
#[tauri::command(async)]
pub fn bundle_export(state: State<'_, AppState>, format: BundleFormat, include_settings: bool, names: Option<Vec<String>>) -> Result<ExportOutcome> {
    let now = chrono::Utc::now();
    let bundle = transfer::build(&state.store, include_settings, names.as_deref(), &now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))?;
    let path = transfer::write_export(&state.store, &bundle, format, &now.format("%Y%m%d-%H%M%S").to_string())?;
    Ok(ExportOutcome { path: path.display().to_string(), text: transfer::to_text(&bundle, format)?, profiles: bundle.profiles.len() })
}

/// What importing `text` would do. Changes nothing.
#[tauri::command]
pub fn bundle_preview(state: State<'_, AppState>, text: String) -> Result<ImportPlan> {
    transfer::plan(&state.store, &transfer::parse(&text)?)
}

#[tauri::command(async)]
pub fn bundle_import(state: State<'_, AppState>, text: String, options: ImportOptions) -> Result<ImportOutcome> {
    transfer::apply(&state.store, &transfer::parse(&text)?, options)
}

/// Every file and folder Anvil writes under its home, with sizes, and why the home is there.
#[tauri::command]
pub async fn footprint(state: State<'_, AppState>) -> Result<anvil_core::footprint::Footprint> {
    let store = state.store.clone();
    let (_, source) = anvil_core::store::Store::locate();
    tokio::task::spawn_blocking(move || anvil_core::footprint::footprint(&store, source)).await.map_err(|e| Error::Other(e.to_string()))
}

// ─── Jobs for other modules (engine_extras) ───

impl Jobs {
    /// Start a job from another module: its id and cancel flag.
    pub fn begin(&self) -> (u64, Arc<AtomicBool>) {
        self.start()
    }
    /// Finish a job started with `begin`.
    pub fn end(&self, id: u64) {
        self.finish(id)
    }
}

// ─── Chat page: saved chats, folders, memories, rich messages (anvil-core chats) ───

use anvil_core::chats::{self as chats_core, Chat, ChatSummary, Folder, Library as ChatLibrary, Memory};

fn chat_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Saved chats, pinned first then newest; with `query`, only chats whose title or text matches.
#[tauri::command]
pub async fn chats_list(state: State<'_, AppState>, query: Option<String>) -> Result<Vec<ChatSummary>> {
    let dir = chats_core::dir(&state.store.root);
    tokio::task::spawn_blocking(move || chats_core::list(&chats_core::load_all(&dir), query.as_deref()))
        .await
        .map_err(|e| Error::Other(e.to_string()))
}

#[tauri::command]
pub fn chat_get(state: State<'_, AppState>, id: String) -> Result<Chat> {
    chats_core::load(&chats_core::dir(&state.store.root), &id)
}

/// Store a chat (creates or replaces it) and return it with its dates set.
#[tauri::command]
pub fn chat_save(state: State<'_, AppState>, chat: Chat) -> Result<Chat> {
    chats_core::save(&chats_core::dir(&state.store.root), chat, &chat_now())
}

#[tauri::command]
pub fn chat_delete(state: State<'_, AppState>, id: String) -> Result<bool> {
    chats_core::delete(&chats_core::dir(&state.store.root), &id)
}

#[tauri::command]
pub fn chat_library(state: State<'_, AppState>) -> Result<ChatLibrary> {
    chats_core::load_library(&state.store.root)
}

#[tauri::command]
pub fn chat_folder_save(state: State<'_, AppState>, folder: Folder) -> Result<ChatLibrary> {
    let root = &state.store.root;
    let mut lib = chats_core::load_library(root)?;
    chats_core::upsert_folder(&mut lib, folder, &chat_now())?;
    chats_core::save_library(root, &lib)?;
    Ok(lib)
}

/// Delete a folder: its chats move out of it and its memories become global, switched off.
#[tauri::command]
pub fn chat_folder_delete(state: State<'_, AppState>, id: String) -> Result<ChatLibrary> {
    let root = &state.store.root;
    let dir = chats_core::dir(root);
    let mut lib = chats_core::load_library(root)?;
    let mut all = chats_core::load_all(&dir);
    let changed = chats_core::delete_folder(&mut lib, &mut all, &id);
    for c in all.into_iter().filter(|c| changed.contains(&c.id)) {
        // Moving out of a folder is not a new message: keep the chat's place in the list.
        let updated = c.updated_at.clone();
        chats_core::save(&dir, c, &updated)?;
    }
    chats_core::save_library(root, &lib)?;
    Ok(lib)
}

#[tauri::command]
pub fn chat_memory_save(state: State<'_, AppState>, memory: Memory) -> Result<ChatLibrary> {
    let root = &state.store.root;
    let mut lib = chats_core::load_library(root)?;
    chats_core::upsert_memory(&mut lib, memory, &chat_now())?;
    chats_core::save_library(root, &lib)?;
    Ok(lib)
}

#[tauri::command]
pub fn chat_memory_delete(state: State<'_, AppState>, id: String) -> Result<ChatLibrary> {
    let root = &state.store.root;
    let mut lib = chats_core::load_library(root)?;
    chats_core::delete_memory(&mut lib, &id);
    chats_core::save_library(root, &lib)?;
    Ok(lib)
}

/// Store the app-wide avatars (the user's and the assistant's) in `chats/_library.json`.
#[tauri::command]
pub fn chat_avatars_save(state: State<'_, AppState>, avatars: chats_core::Avatars) -> Result<ChatLibrary> {
    chats_core::validate_avatars(&avatars)?;
    let root = &state.store.root;
    let mut lib = chats_core::load_library(root)?;
    lib.avatars = avatars;
    chats_core::save_library(root, &lib)?;
    Ok(lib)
}

/// Ask the chat's model for a short title (thinking off, a few tokens). The answer is cleaned
/// (`chats::clean_model_title`); an answer with nothing usable is an error, so the UI keeps the
/// title it has.
#[tauri::command]
pub async fn chat_title(state: State<'_, AppState>, base_url: String, model: String, first_user: String, first_reply: String) -> Result<String> {
    let endpoint_key = crate::engine_extras::key_for(&state, &base_url);
    let messages = chats_core::title_request(&first_user, &first_reply);
    let mut overrides = anvil_core::chat::thinking_overrides("off", false);
    overrides["temperature"] = serde_json::json!(0.2);
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut text = String::new();
    anvil_core::chat::stream_chat_keyed(&base_url, endpoint_key.as_deref(), &model, &messages, &overrides, 48, &cancel, |c, _| text.push_str(c)).await?;
    chats_core::clean_model_title(&text).ok_or_else(|| Error::Invalid("the model did not suggest a usable title".into()))
}

#[derive(Serialize)]
pub struct ChatExport {
    pub path: String,
    pub text: String,
    pub chats: usize,
}

/// Export chats (the given ids, or all) as "markdown" or "json" to `<home>/exports/`; "memories"
/// exports the memories as Markdown. JSON carries folders and memories too, for import.
#[tauri::command]
pub fn chats_export(state: State<'_, AppState>, ids: Option<Vec<String>>, format: String) -> Result<ChatExport> {
    let root = &state.store.root;
    let lib = chats_core::load_library(root)?;
    let dir = chats_core::dir(root);
    let mut chats = match &ids {
        Some(ids) => ids.iter().map(|id| chats_core::load(&dir, id)).collect::<Result<Vec<_>>>()?,
        None => chats_core::load_all(&dir),
    };
    chats.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    let (text, ext) = match format.as_str() {
        "json" => (serde_json::to_string_pretty(&chats_core::bundle(chats.clone(), &lib, &chat_now()))?, "json"),
        "markdown" => {
            let folder_name = |c: &Chat| c.folder_id.as_ref().and_then(|f| lib.folders.iter().find(|x| &x.id == f)).map(|f| f.name.clone());
            let parts: Vec<String> = chats.iter().map(|c| chats_core::to_markdown(c, folder_name(c).as_deref())).collect();
            (parts.join("\n---\n\n"), "md")
        }
        "memories" => (chats_core::memories_markdown(&lib), "md"),
        other => return Err(Error::Invalid(format!("unknown export format {other}"))),
    };
    let stem = match (&ids, format.as_str()) {
        (_, "memories") => "anvil-memories".to_string(),
        (Some(ids), _) if ids.len() == 1 => format!("anvil-chat-{}", ids[0].chars().take(8).collect::<String>()),
        _ => "anvil-chats".to_string(),
    };
    let out_dir = root.join("exports");
    std::fs::create_dir_all(&out_dir)?;
    let path = out_dir.join(format!("{stem}-{}.{ext}", chrono::Utc::now().format("%Y%m%d-%H%M%S")));
    std::fs::write(&path, &text)?;
    let count = if format == "memories" { 0 } else { chats.len() };
    Ok(ChatExport { path: path.display().to_string(), text, chats: count })
}

/// Import an `anvil-chats/1` file (or one exported chat). Never overwrites anything.
#[tauri::command]
pub fn chats_import(state: State<'_, AppState>, text: String) -> Result<chats_core::ImportOutcome> {
    let root = &state.store.root;
    let mut lib = chats_core::load_library(root)?;
    let out = chats_core::import(&chats_core::dir(root), &mut lib, chats_core::parse_import(&text)?, &chat_now())?;
    chats_core::save_library(root, &lib)?;
    Ok(out)
}

/// Whether a model takes images and the context it is loaded with, asked of its own engine.
#[tauri::command]
pub async fn chat_model_caps(base_url: String, engine: String, model: String) -> anvil_core::chat::ModelCaps {
    anvil_core::chat::model_caps(&base_url, &engine, &model).await
}

#[derive(Deserialize)]
pub struct ChatStreamRequest {
    pub base_url: String,
    pub model: String,
    /// Text or OpenAI-style content parts; images only as `data:` URLs.
    pub messages: Vec<anvil_core::chat::ChatMessage>,
    /// "off", "on" or "default".
    pub thinking: String,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    /// Nucleus sampling, 0 to 1 (a chat preset can set it).
    #[serde(default)]
    pub top_p: Option<f64>,
}

/// Stream a chat reply with images, text attachments and temperature. Same events: `chat://delta`, then
/// `job://done` with the stats as JSON.
#[tauri::command]
pub fn chat_stream(app: AppHandle, state: State<'_, AppState>, req: ChatStreamRequest) -> Result<u64> {
    anvil_core::chat::check_local_images(&req.messages)?;
    if let Some(t) = req.temperature {
        if !(0.0..=2.0).contains(&t) {
            return Err(Error::Invalid("temperature must be between 0 and 2".into()));
        }
    }
    if let Some(p) = req.top_p {
        // Checked before a job starts: a job left unfinished blocks app updates.
        if !(0.0..=1.0).contains(&p) {
            return Err(Error::Invalid("top_p must be between 0 and 1".into()));
        }
    }
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let mut overrides = anvil_core::chat::thinking_overrides(&req.thinking, false);
    if let (Some(t), Some(o)) = (req.temperature, overrides.as_object_mut()) {
        o.insert("temperature".into(), serde_json::json!(t));
    }
    if let Some(p) = req.top_p {
        if let Some(o) = overrides.as_object_mut() {
            o.insert("top_p".into(), serde_json::json!(p));
        }
    }
    // The endpoint's API key (Settings), as suggestions and tool runs send it.
    let endpoint_key = crate::engine_extras::key_for(&state, &req.base_url);
    tauri::async_runtime::spawn(async move {
        let app2 = app.clone();
        // Chunks are coalesced (about 25 events a second at most), and the rest is sent before done.
        let batch = std::sync::Arc::new(std::sync::Mutex::new(anvil_core::delta_batch::DeltaBatch::default()));
        let batch2 = batch.clone();
        let r = anvil_core::chat::stream_chat_keyed(&req.base_url, endpoint_key.as_deref(), &req.model, &req.messages, &overrides, req.max_tokens.unwrap_or(4096), &cancel, move |c, r| {
            let out = batch2.lock().ok().and_then(|mut b| b.push(c, r, std::time::Instant::now()));
            if let Some((content, reasoning)) = out {
                let _ = app2.emit("chat://delta", ChatDelta { job, content, reasoning });
            }
        })
        .await
        .and_then(|stats| Ok(Some(serde_json::to_string(&stats)?)));
        if let Some((content, reasoning)) = batch.lock().ok().and_then(|mut b| b.take()) {
            let _ = app.emit("chat://delta", ChatDelta { job, content, reasoning });
        }
        jobs.finish(job);
        emit_done(&app, job, "chat", r);
    });
    Ok(job)
}

// Built-in default profiles (Profiles page): read-only templates, hide and restore, apply, and
// what a profile changes (command, request settings, VRAM estimate, trade-off).

#[derive(Serialize)]
pub struct DefaultsView {
    families: Vec<anvil_core::defaults::DefaultFamily>,
    defaults: Vec<anvil_core::defaults::DefaultProfile>,
    status: Vec<anvil_core::defaults::DefaultStatus>,
}

#[tauri::command]
pub fn defaults_list(state: State<'_, AppState>) -> Result<DefaultsView> {
    use anvil_core::defaults as d;
    let all = d::defaults();
    let status = d::status(&all, &state.store.profiles()?, &state.store.settings()?.hidden_defaults);
    Ok(DefaultsView { families: d::families(), defaults: all, status })
}

#[tauri::command]
pub fn default_hide(state: State<'_, AppState>, id: String, hidden: bool) -> Result<()> {
    anvil_core::defaults::set_hidden(&state.store, &id, hidden)
}

#[tauri::command]
pub fn defaults_restore(state: State<'_, AppState>) -> Result<anvil_core::defaults::RestoreOutcome> {
    anvil_core::defaults::restore(&state.store)
}

#[tauri::command]
pub fn default_apply(state: State<'_, AppState>, id: String, model: String, name: Option<String>) -> Result<Profile> {
    anvil_core::defaults::apply(&state.store, &id, &model, name.as_deref())
}

#[derive(Serialize)]
pub struct ProfileEffect {
    /// The exact command Anvil runs at Start.
    command: anvil_core::profiles::CommandPreview,
    /// Fields merged into every chat request made with the profile.
    request: serde_json::Value,
    /// Memory estimate for the whole setup (all slots); `None` without a GGUF file, and when the
    /// context is Auto (`fit_note` says who sizes it then).
    fit: Option<fit::FitEstimate>,
    /// With an Auto context: who sizes it, and what the model alone needs.
    fit_note: Option<String>,
    /// The file the estimate read (file name only).
    model_file: Option<String>,
    tradeoff: String,
}

/// What a profile changes. `model_path` is the GGUF file for the estimate; for llama.cpp the
/// profile's own model path is used when it is a file.
#[tauri::command]
pub async fn profile_effect(state: State<'_, AppState>, profile: Profile, model_path: Option<String>) -> Result<ProfileEffect> {
    let share = state.store.settings()?.unified_gpu_share;
    let inst = install::find_installation(profile.engine, &state.store.engines_dir());
    let program = inst.path.unwrap_or_else(|| anvil_core::profiles::default_program(profile.engine).to_string());
    tokio::task::spawn_blocking(move || {
        let file = model_path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .or_else(|| (profile.model.to_ascii_lowercase().ends_with(".gguf") && Path::new(&profile.model).is_file()).then(|| profile.model.clone()));
        // Start passes a projector found beside the model file (vision on); so does the preview.
        // llama.cpp: checked against the installed build's --help (read once per build).
        let help = (profile.engine == EngineKind::LlamaCpp).then(|| crate::llama_help::read(Path::new(&program))).flatten();
        let resolved = profile.with_auto_mmproj(file.as_deref());
        let command = resolved.command_preview_with(&program, None, help.as_ref());
        let model_file = file.as_deref().and_then(|f| Path::new(f).file_name()).map(|n| n.to_string_lossy().into_owned());
        let estimate = file.as_deref().map(|f| {
            let budget = fit::memory_budget(&hardware::detect_cached(), share);
            fit::profile_estimate_for(Path::new(f), &resolved, &budget)
        });
        let (fit, fit_note) = match estimate {
            Some(Err(reason)) => (None, Some(reason.to_owned())),
            estimate if profile.context.is_none() => {
                let model_alone = estimate.and_then(|result| result.ok()).map(|e| e.total_bytes);
                (None, Some(anvil_core::engines::launch::auto_context_note(profile.engine, model_alone)))
            }
            estimate => (estimate.and_then(|result| result.ok()), None),
        };
        Ok(ProfileEffect {
            command,
            request: profile.request_overrides(),
            fit,
            fit_note,
            model_file,
            tradeoff: anvil_core::defaults::tradeoff_line(&profile),
        })
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

// ─── Chat page: presets ("setups"), app defaults and suggested replies (docs/CHAT.md) ───

use anvil_core::chat_presets as presets_core;

/// Built-in presets not hidden, the user's presets, the hidden built-ins and the app defaults.
#[tauri::command]
pub fn chat_presets(state: State<'_, AppState>) -> Result<presets_core::PresetView> {
    Ok(presets_core::view(&presets_core::load(&state.store.root)?))
}

/// Add or replace one of the user's presets (built-ins are read-only).
#[tauri::command]
pub fn chat_preset_save(state: State<'_, AppState>, preset: presets_core::Preset) -> Result<presets_core::PresetView> {
    let root = &state.store.root;
    let mut f = presets_core::load(root)?;
    presets_core::upsert(&mut f, preset, &chat_now())?;
    presets_core::save(root, &f)?;
    Ok(presets_core::view(&f))
}

/// Delete one of the user's presets, or hide a built-in.
#[tauri::command]
pub fn chat_preset_delete(state: State<'_, AppState>, id: String) -> Result<presets_core::PresetView> {
    let root = &state.store.root;
    let mut f = presets_core::load(root)?;
    if presets_core::delete(&mut f, &id)? {
        presets_core::save(root, &f)?;
    }
    Ok(presets_core::view(&f))
}

/// Show the hidden built-in presets again.
#[tauri::command]
pub fn chat_presets_restore(state: State<'_, AppState>) -> Result<presets_core::PresetView> {
    let root = &state.store.root;
    let mut f = presets_core::load(root)?;
    presets_core::restore(&mut f);
    presets_core::save(root, &f)?;
    Ok(presets_core::view(&f))
}

/// Store the app defaults for Chat (reading pace, suggested replies, the new-chat preset).
#[tauri::command]
pub fn chat_defaults_save(state: State<'_, AppState>, defaults: presets_core::ChatDefaults) -> Result<presets_core::PresetView> {
    let root = &state.store.root;
    let mut f = presets_core::load(root)?;
    presets_core::set_defaults(&mut f, defaults)?;
    presets_core::save(root, &f)?;
    Ok(presets_core::view(&f))
}

#[derive(Deserialize)]
pub struct ChatSuggestRequest {
    pub base_url: String,
    pub model: String,
    /// The conversation so far (system prompt first, ending with the reply), as sent to the engine.
    pub messages: Vec<anvil_core::chat::ChatMessage>,
    /// How many, how long, what style (`None`: 3 varied short ones).
    #[serde(default)]
    pub options: Option<anvil_core::chats::SuggestOptions>,
    /// Suggestions already shown ("More"): the new ones must differ.
    #[serde(default)]
    pub exclude: Vec<String>,
}

/// Ask the model for suggested replies (2 to 8, per `options`), as a cancelable job (`job_cancel`). `job://done`
/// has kind "suggest" and, when it worked, the suggestions as a JSON array in `value`.
#[tauri::command]
pub fn chat_suggest(app: AppHandle, state: State<'_, AppState>, req: ChatSuggestRequest) -> Result<u64> {
    anvil_core::chat::check_local_images(&req.messages)?;
    let options = req.options.clone().unwrap_or_default();
    anvil_core::chats::validate_suggest_options(&options)?;
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let endpoint_key = crate::engine_extras::key_for(&state, &req.base_url);
    tauri::async_runtime::spawn(async move {
        let r = anvil_core::chat_suggest::suggest(&req.base_url, endpoint_key.as_deref(), &req.model, &req.messages, &options, &req.exclude, true, &cancel)
            .await
            .and_then(|list| Ok(Some(serde_json::to_string(&list)?)));
        jobs.finish(job);
        emit_done(&app, job, "suggest", r);
    });
    Ok(job)
}

/// Re-read the exact four local results. No inference or network access.
#[tauri::command]
pub fn verification_review(
    state: State<'_, AppState>,
    template: String,
    runs: [anvil_core::bench::verification::Run; 4],
    pause: u32,
) -> Result<anvil_core::bench::verification::Review> {
    let load = |i: usize| state.store.result(&runs[i].id);
    Ok(anvil_core::bench::verification::review(
        &state.store.result(&template)?,
        [&load(0)?, &load(1)?, &load(2)?, &load(3)?],
        &runs,
        pause,
    ))
}
