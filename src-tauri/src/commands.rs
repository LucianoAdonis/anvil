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

use crate::engines_run::StartedEngine;
use crate::AppState;

#[derive(Default)]
pub struct Jobs {
    next: AtomicU64,
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
}

impl Jobs {
    fn start(&self) -> (u64, Arc<AtomicBool>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let flag = Arc::new(AtomicBool::new(false));
        self.cancels.lock().unwrap().insert(id, flag.clone());
        (id, flag)
    }
    fn finish(&self, id: u64) {
        self.cancels.lock().unwrap().remove(&id);
    }
}

#[derive(Serialize, Clone)]
struct JobProgress<T: Serialize + Clone> {
    job: u64,
    kind: &'static str,
    data: T,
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

fn emit_done(app: &AppHandle, job: u64, kind: &'static str, r: std::result::Result<Option<String>, Error>) {
    let (ok, message, value) = match r {
        Ok(v) => (true, "done".to_string(), v),
        Err(e) => (false, e.to_string(), None),
    };
    let _ = app.emit("job://done", JobDone { job, kind, ok, message, value });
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
    tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| Error::Other(e.to_string()))
}

#[tauri::command]
pub async fn engines_detect(state: State<'_, AppState>) -> Result<Vec<EngineStatus>> {
    let settings = state.store.settings()?;
    let mut found = detect::detect_local(&settings.ports, None).await;
    let client = detect::client(std::time::Duration::from_secs(3));
    for url in &settings.extra_endpoints {
        if let Ok(Some(s)) = detect::probe_url(&client, url, None).await {
            found.push(s);
        }
    }
    Ok(found)
}

#[derive(Serialize)]
pub struct EngineInstall {
    installation: Installation,
    plan: InstallPlan,
}

#[tauri::command]
pub fn engines_installed(state: State<'_, AppState>) -> Vec<EngineInstall> {
    let dir = state.store.engines_dir();
    [EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama, EngineKind::Strata]
        .into_iter()
        .map(|k| EngineInstall { installation: install::find_installation(k, &dir), plan: install::install_plan(k, Os::current()) })
        .collect()
}

async fn install_llamacpp(app: &AppHandle, job: u64, engines_dir: PathBuf, cancel: Arc<AtomicBool>) -> Result<Option<String>> {
    let progress = |msg: String| {
        let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: msg });
    };
    progress("Reading the latest llama.cpp release".into());
    let release = install::latest_github_release("ggml-org/llama.cpp").await?;
    let hw = tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| Error::Other(e.to_string()))?;
    let pick = install::choose_llamacpp_asset(&release.assets, Os::current(), hw.primary_gpu_vendor())
        .ok_or_else(|| Error::Other(format!("no llama.cpp build in {} matches this machine", release.tag)))?;
    let target = engines_dir.join("llamacpp").join("current");
    let staging = engines_dir.join("llamacpp").join(format!("{}.staging", release.tag));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    for asset in std::iter::once(&pick.main).chain(pick.extra.iter()) {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Other("cancelled".into()));
        }
        progress(format!("Downloading {} ({:.0} MB)", asset.name, asset.size as f64 / 1e6));
        let bytes = client.get(&asset.url).send().await?.error_for_status()?.bytes().await?;
        let zip_path = staging.join(&asset.name);
        std::fs::write(&zip_path, &bytes)?;
        progress(format!("Extracting {}", asset.name));
        install::extract_zip(&zip_path, &staging)?;
        std::fs::remove_file(&zip_path)?;
    }
    std::fs::write(staging.join("ANVIL_VERSION"), &release.tag)?;
    let _ = std::fs::remove_dir_all(&target);
    std::fs::rename(&staging, &target)?;
    progress(format!("Installed llama.cpp {}", release.tag));
    Ok(Some(release.tag))
}

/// Install an engine. llama.cpp is downloaded and extracted by Anvil; the others run the
/// official installer command shown in the plan (winget/brew), or fail with the page to open.
#[tauri::command]
pub fn engine_install(app: AppHandle, state: State<'_, AppState>, kind: EngineKind) -> Result<u64> {
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let engines_dir = state.store.engines_dir();
    tauri::async_runtime::spawn(async move {
        let r = if kind == EngineKind::LlamaCpp {
            install_llamacpp(&app, job, engines_dir, cancel).await
        } else {
            let plan = install::install_plan(kind, Os::current());
            match plan.command {
                Some(cmd) => {
                    let _ = app.emit("job://progress", JobProgress { job, kind: "install", data: format!("Running: {}", cmd.join(" ")) });
                    tokio::task::spawn_blocking(move || {
                        let out = std::process::Command::new(&cmd[0]).args(&cmd[1..]).output()?;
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

#[tauri::command]
pub fn engine_start(state: State<'_, AppState>, profile: Profile) -> Result<StartedEngine> {
    let dir = state.store.engines_dir();
    let inst = install::find_installation(profile.engine, &dir);
    let exe = inst
        .path
        .ok_or_else(|| Error::Other(format!("{} is not installed", profile.engine.display_name())))?;
    let model_path = if profile.engine == EngineKind::LlamaCpp && !Path::new(&profile.model).is_file() {
        // Resolve a file name against the scanned library.
        let settings = state.store.settings()?;
        library_files(&state, &settings).into_iter().find(|f| f.file_name == profile.model).map(|f| f.path)
    } else {
        None
    };
    state.running.start(&profile, &exe, model_path.as_deref())
}

#[tauri::command]
pub fn engine_stop(state: State<'_, AppState>, profile: String) -> Result<bool> {
    state.running.stop(&profile)
}

#[tauri::command]
pub fn engines_started(state: State<'_, AppState>) -> Vec<StartedEngine> {
    state.running.list()
}

fn library_files(state: &State<'_, AppState>, settings: &Settings) -> Vec<scan::LibraryFile> {
    let mut dirs = scan::default_model_dirs(&state.store.models_dir());
    dirs.extend(settings.model_dirs.iter().map(PathBuf::from).filter(|p| p.is_dir()));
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
    Ok(library_files(&state, &settings))
}

#[tauri::command]
pub async fn gguf_info(path: String) -> Result<gguf::GgufInfo> {
    tokio::task::spawn_blocking(move || gguf::read_gguf_header(Path::new(&path)))
        .await
        .map_err(|e| Error::Other(e.to_string()))?
}

#[tauri::command]
pub async fn fit_estimate(path: String, context: u64, cache_type: String) -> Result<Option<fit::FitEstimate>> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let info = gguf::read_gguf_header(p)?;
        let size = std::fs::metadata(p)?.len();
        let hw = hardware::detect();
        let vram = hw.gpus.iter().map(|g| g.vram_total_mb).max().unwrap_or(0) * (1 << 20);
        Ok(fit::input_from_gguf(&info, size, context, &cache_type, vram, hw.ram_total_bytes).map(|i| fit::estimate(&i)))
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

/// Make a library file visible to an engine that reads a models folder (LM Studio).
#[tauri::command]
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
            let dst = home.join(".lmstudio").join("models").join(publisher).join(repo).join(file);
            link::expose(&src, &dst, allow_copy)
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

#[tauri::command]
pub fn hf_download(app: AppHandle, state: State<'_, AppState>, repo: String, path: String, sha256: Option<String>) -> Result<u64> {
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let dest = state.store.models_dir().join(repo.replace('/', std::path::MAIN_SEPARATOR_STR)).join(
        Path::new(&path).file_name().ok_or_else(|| Error::Invalid("bad file path".into()))?,
    );
    tauri::async_runtime::spawn(async move {
        let app2 = app.clone();
        let r = hf::download(&repo, &path, &dest, sha256.as_deref(), None, &cancel, move |p| {
            let _ = app2.emit("job://progress", JobProgress { job, kind: "download", data: p });
        })
        .await
        .map(|_| Some(dest.display().to_string()));
        jobs.finish(job);
        emit_done(&app, job, "download", r);
    });
    Ok(job)
}

#[tauri::command]
pub fn profiles_list(state: State<'_, AppState>) -> Result<Vec<Profile>> {
    state.store.profiles()
}

#[tauri::command]
pub fn profile_save(state: State<'_, AppState>, profile: Profile) -> Result<()> {
    state.store.save_profile(&profile)
}

#[tauri::command]
pub fn profile_delete(state: State<'_, AppState>, name: String) -> Result<()> {
    state.store.delete_profile(&name)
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
            let v = match t.as_str() {
                "off" => serde_json::json!({"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}}),
                "on" => serde_json::json!({"chat_template_kwargs":{"enable_thinking":true}}),
                _ => serde_json::json!({}),
            };
            (v, t)
        }
    };
    let (job, cancel) = state.jobs.start();
    let jobs = state.jobs.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let hw = tokio::task::spawn_blocking(hardware::detect).await.ok().map(|h| h.summary());
        let cfg = RunConfig {
            base_url: req.base_url,
            model: req.model,
            api_key: None,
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
        let r = runner::run(cfg, cancel, on_progress).await.and_then(|res| {
            store.save_result(&res)?;
            Ok(Some(res.id))
        });
        jobs.finish(job);
        emit_done(&app, job, "bench", r);
    });
    Ok(job)
}

#[tauri::command]
pub fn results_list(state: State<'_, AppState>) -> Result<Vec<BenchResult>> {
    state.store.results()
}

#[tauri::command]
pub fn result_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    state.store.delete_result(&id)
}

/// Markdown for one result, or a comparison when `compare_to` is given.
#[tauri::command]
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
pub fn settings_save(state: State<'_, AppState>, settings: Settings) -> Result<()> {
    state.store.save_settings(&settings)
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

/// Share one saved result. Requires the setting to be on and a build with a submit key.
#[tauri::command]
pub async fn result_share(state: State<'_, AppState>, id: String) -> Result<anvil_core::share::SubmitOutcome> {
    let key = anvil_core::share::SUBMIT_KEY
        .ok_or_else(|| Error::Other("this build cannot share results (no submit key); official releases can".into()))?;
    let mut settings = state.store.settings()?;
    if !settings.share_results {
        return Err(Error::Invalid("turn on result sharing in Settings first".into()));
    }
    let install_id = match settings.install_id.clone() {
        Some(i) => i,
        None => {
            let i = anvil_core::share::new_install_id();
            settings.install_id = Some(i.clone());
            state.store.save_settings(&settings)?;
            i
        }
    };
    let result = state
        .store
        .results()?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| Error::Invalid(format!("no result {id}")))?;
    let sub = anvil_core::share::build_submission(&result, &install_id)?;
    anvil_core::share::submit(&settings.community_url, &sub, key).await
}

#[tauri::command]
pub async fn community_results(state: State<'_, AppState>, model: Option<String>) -> Result<Vec<serde_json::Value>> {
    let url = state.store.settings()?.community_url;
    anvil_core::share::community(&url, model.as_deref(), 100).await
}
