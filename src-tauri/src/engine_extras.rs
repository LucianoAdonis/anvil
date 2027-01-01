//! Engine presence (window open, background, server on with or without a model), API keys per
//! endpoint, and model operations (pull, load, unload, run) for LM Studio, Ollama and llama.cpp.
//! The logic lives in `anvil_core::engines::{presence, model_ops}` and `anvil_core::secrets`.

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;

use anvil_core::engines::install;
use anvil_core::engines::runstate::ManagedRecord;
use anvil_core::engines::model_ops::{self, EngineLocalModel, ModelOpsSupport, PullProgress, RunPlan, RunTarget};
use anvil_core::engines::start_guard::StartDecision;
use anvil_core::engines::presence::{self, EnginePresence};
use anvil_core::engines::{detect, EngineKind, EngineStatus};
use anvil_core::library::vision::VisionFile;
use anvil_core::profiles::Profile;
use anvil_core::secrets::{KeyEntry, KeyStore};
use anvil_core::{hf, Error, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::engines_run::StartedEngine;
use crate::AppState;

fn keys(state: &AppState) -> KeyStore {
    KeyStore::open(&state.store.root)
}

/// Every stored (endpoint, key), read from the OS store once and kept in memory until a key is
/// set or cleared: the sweep runs every few seconds and the keychain is slow (and on macOS can
/// prompt).
static KEY_TABLE: std::sync::Mutex<Option<Vec<(String, String)>>> = std::sync::Mutex::new(None);

fn key_table(state: &AppState) -> Vec<(String, String)> {
    if let Some(t) = KEY_TABLE.lock().ok().and_then(|t| t.clone()) {
        return t;
    }
    let store = keys(state);
    let table: Vec<(String, String)> = store.list().into_iter().filter(|e| e.endpoint != hf::HF).filter_map(|e| store.get(&e.endpoint).map(|k| (e.endpoint, k))).collect();
    if let Ok(mut t) = KEY_TABLE.lock() {
        *t = Some(table.clone());
    }
    table
}

fn forget_key_table() {
    if let Ok(mut t) = KEY_TABLE.lock() {
        *t = None;
    }
}

/// The stored key for an endpoint, if any.
pub fn key_for(state: &AppState, url: &str) -> Option<String> {
    let n = anvil_core::secrets::normalize_endpoint(url);
    key_table(state).into_iter().find(|(e, _)| *e == n).map(|(_, k)| k)
}

/// Probe the local ports, each with its stored key.
pub async fn detect_keyed(state: &AppState, ports: &[u16]) -> Vec<EngineStatus> {
    let table = key_table(state);
    detect::detect_local_keyed(ports, move |url| {
        let n = anvil_core::secrets::normalize_endpoint(url);
        table.iter().find(|(e, _)| *e == n).map(|(_, k)| k.clone())
    })
    .await
}

/// The base URLs one detection sweep probes: the ports from Settings, Ollama's address
/// (`OLLAMA_HOST`), the address of every live run of Anvil's (the start guard may have put one
/// on a port the settings do not list) and the extra endpoints.
fn sweep_urls(state: &AppState, settings: &anvil_core::store::Settings) -> Vec<String> {
    let mut urls: Vec<String> = settings.ports.iter().map(|p| format!("http://127.0.0.1:{p}")).collect();
    urls.push(crate::engine_guard::ollama_env_base());
    // Docker Model Runner serves its OpenAI API under /engines on 12434.
    urls.push("http://127.0.0.1:12434/engines".into());
    urls.extend(state.running.records().into_iter().filter(|r| r.is_live()).map(|r| r.base_url));
    urls.extend(settings.extra_endpoints.iter().cloned());
    urls
}

/// One detection sweep (each address once, all at the same time, each with its stored key).
/// Every view's engine list comes from this.
pub async fn sweep(state: &AppState) -> Result<Vec<EngineStatus>> {
    sweep_scope(state, false).await
}

/// Repeat only needs local targets. Do not contact configured remote endpoints for a review.
pub async fn local_sweep(state: &AppState) -> Result<Vec<EngineStatus>> {
    sweep_scope(state, true).await
}

async fn sweep_scope(state: &AppState, local_only: bool) -> Result<Vec<EngineStatus>> {
    let settings = state.store.settings()?;
    let mut urls = sweep_urls(state, &settings);
    if local_only {
        urls.retain(|url| detect::is_loopback(url));
    }
    let table = key_table(state);
    let mut found = detect::detect_urls(&urls, move |url| {
        let n = anvil_core::secrets::normalize_endpoint(url);
        table.iter().find(|(e, _)| *e == n).map(|(_, k)| k.clone())
    })
    .await;
    crate::router_run::fix_contexts(state, &mut found);
    // A server Anvil started is the engine Anvil started: llamafile and llama.cpp answer alike,
    // and the build-number heuristic that tells them apart cannot be re-checked (08-12).
    let live = state.running.records();
    for s in found.iter_mut() {
        if let Some(r) = live.iter().find(|r| r.is_live() && r.pid.is_some() && anvil_core::engines::runstate::same_endpoint(&r.base_url, &s.base_url)) {
            if r.engine != s.kind && anvil_core::engines::start_guard::same_engine(r.engine, s.kind) {
                s.kind = r.engine;
            }
        }
    }
    Ok(found)
}

/// Local ports, Anvil's own runs and the extra endpoints from Settings, with keys.
pub async fn detect_all(state: &AppState) -> Result<Vec<EngineStatus>> {
    sweep(state).await
}

#[derive(Serialize)]
pub struct PresenceView {
    pub engines: Vec<EnginePresence>,
    /// One line for the status bar.
    pub summary: String,
}

/// Presence from servers already detected and a fresh process list.
pub async fn presence_view(detected: &[EngineStatus]) -> Result<PresenceView> {
    let procs = tokio::task::spawn_blocking(presence::snapshot_processes).await.map_err(|e| Error::Other(e.to_string()))?;
    let engines = presence::presence_all(detected, &procs);
    Ok(PresenceView { summary: presence::summary_line(&engines), engines })
}

/// What each engine is doing: window open or not, server on, model loaded (which one).
#[tauri::command]
pub async fn engines_presence(state: State<'_, AppState>) -> Result<PresenceView> {
    let detected = sweep(&state).await?;
    presence_view(&detected).await
}

// ─── API keys per endpoint ───

#[tauri::command(async)]
pub fn endpoint_keys(state: State<'_, AppState>) -> Vec<KeyEntry> {
    keys(&state).list().into_iter().filter(|e| e.endpoint != hf::HF).collect()
}

/// Store a key for an endpoint. The key is never returned, logged or written to settings.
#[tauri::command(async)]
pub fn endpoint_key_set(state: State<'_, AppState>, endpoint: String, key: String) -> Result<KeyEntry> {
    let e = keys(&state).set(&endpoint, &key);
    forget_key_table();
    let e = e?;
    log::info!("stored an API key for {} in the {:?} store", e.endpoint, e.backend);
    Ok(e)
}

#[tauri::command(async)]
pub fn endpoint_key_clear(state: State<'_, AppState>, endpoint: String) -> Result<()> {
    let r = keys(&state).clear(&endpoint);
    forget_key_table();
    r?;
    log::info!("cleared the API key for {}", anvil_core::secrets::normalize_endpoint(&endpoint));
    Ok(())
}

// ─── Hugging Face sign-in ───

/// Which Hugging Face token is stored, if any (its last characters, never the token).
#[tauri::command(async)]
pub fn hf_token(state: State<'_, AppState>) -> Option<KeyEntry> {
    keys(&state).list().into_iter().find(|e| e.endpoint == hf::HF)
}

/// Store a Hugging Face token once Hugging Face accepts it. Downloads send it from then on.
#[tauri::command]
pub async fn hf_token_set(state: State<'_, AppState>, token: String) -> Result<KeyEntry> {
    let token = hf::clean_token(&token)?;
    hf::check_token(token).await?;
    let e = keys(&state).set(hf::HF, token)?;
    log::info!("stored a Hugging Face token in the {:?} store", e.backend);
    Ok(e)
}

#[tauri::command(async)]
pub fn hf_token_clear(state: State<'_, AppState>) -> Result<()> {
    keys(&state).clear(hf::HF)
}

// ─── Model operations ───

fn quiet(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let _ = cmd;
}

fn exe_of(state: &AppState, kind: EngineKind) -> Result<String> {
    install::find_installation(kind, &state.store.engines_dir())
        .path
        .ok_or_else(|| Error::Other(format!("{} is not installed", kind.display_name())))
}

async fn run_cli(exe: String, args: Vec<String>, timeout: Duration) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut cmd = std::process::Command::new(&exe);
        cmd.args(&args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        quiet(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| Error::Other(format!("could not run {exe}: {e}")))?;
        let mut out = child.stdout.take().unwrap();
        let mut err = child.stderr.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = out.read_to_string(&mut s);
            s
        });
        let ereader = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = err.read_to_string(&mut s);
            s
        });
        let start = std::time::Instant::now();
        let status = loop {
            if let Some(s) = child.try_wait()? {
                break s;
            }
            if start.elapsed() > timeout {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Error::Other(format!("{} {} took longer than {}s", short(&exe), args.join(" "), timeout.as_secs())));
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let stdout = reader.join().unwrap_or_default();
        let stderr = ereader.join().unwrap_or_default();
        if status.success() {
            Ok(stdout)
        } else {
            let msg = stderr.lines().chain(stdout.lines()).filter(|l| !l.trim().is_empty()).last().unwrap_or("").to_string();
            Err(Error::Other(format!("{} {} failed: {msg}", short(&exe), args.join(" "))))
        }
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

fn short(exe: &str) -> String {
    Path::new(exe).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| exe.to_string())
}

/// Where Ollama answers: `OLLAMA_HOST` from Anvil's environment, or 11434.
fn ollama_url() -> String {
    crate::engine_guard::ollama_env_base()
}

/// The Ollama server that answers, as detected (any port), else the `OLLAMA_HOST` address.
async fn ollama_base(state: &AppState) -> String {
    sweep(state).await.ok().and_then(|d| d.into_iter().find(|s| s.running && s.kind == EngineKind::Ollama).map(|s| s.base_url)).unwrap_or_else(ollama_url)
}

fn port_text(url: &str) -> String {
    anvil_core::engines::start_guard::port_of(url).map(|p| format!(":{p}")).unwrap_or_else(|| url.to_string())
}

/// The llama-swap server that answers (its models as detection read them).
async fn llamaswap(state: &AppState) -> Result<EngineStatus> {
    sweep(state).await?.into_iter().find(|s| s.running && s.kind == EngineKind::LlamaSwap).ok_or_else(|| Error::Other("llama-swap is not running: start it on its card first".into()))
}

/// A request to llama-swap with its stored key, if any.
fn llamaswap_req(state: &AppState, method: reqwest::Method, url: &str, base: &str) -> reqwest::RequestBuilder {
    let r = http().request(method, url);
    match key_for(state, base) {
        Some(k) => r.bearer_auth(k),
        None => r,
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_millis(800)).build().expect("reqwest client")
}

async fn lms_models(state: &AppState) -> Result<Vec<EngineLocalModel>> {
    let exe = exe_of(state, EngineKind::LmStudio)?;
    let ls = run_cli(exe.clone(), vec!["ls".into(), "--json".into()], Duration::from_secs(60)).await?;
    let ps = run_cli(exe, vec!["ps".into(), "--json".into()], Duration::from_secs(30)).await.ok();
    model_ops::parse_lms_models(&ls, ps.as_deref())
}

async fn ollama_models(state: &AppState) -> Result<Vec<EngineLocalModel>> {
    let c = http();
    let base = ollama_base(state).await;
    let tags = c
        .get(format!("{base}/api/tags"))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| Error::Other(format!("Ollama is not answering on {}: start it first (Launch on its card)", port_text(&base))))?
        .text()
        .await?;
    let ps = match c.get(format!("{base}/api/ps")).timeout(Duration::from_secs(5)).send().await {
        Ok(r) => r.text().await.ok(),
        Err(_) => None,
    };
    model_ops::parse_ollama_local(&tags, ps.as_deref())
}

async fn llamacpp_models(state: &State<'_, AppState>) -> Result<Vec<EngineLocalModel>> {
    let files = crate::commands::library_scan(state.clone()).await?;
    let detected = detect_all(state).await.unwrap_or_default();
    let served: Vec<String> = detected
        .iter()
        .filter(|d| d.kind == EngineKind::LlamaCpp)
        .flat_map(|d| d.models.iter().filter(|m| m.loaded).map(|m| m.id.replace('\\', "/").to_ascii_lowercase()))
        .collect();
    let managed: Vec<String> = state.running.records().into_iter().filter(|r| r.alive && r.engine == EngineKind::LlamaCpp).filter_map(|r| r.profile.map(|p| p.model)).collect();
    Ok(files
        .into_iter()
        .filter(|f| !f.mmproj && !f.extra_shard)
        .map(|f| {
            let norm = f.path.replace('\\', "/").to_ascii_lowercase();
            let fname = f.file_name.to_ascii_lowercase();
            let loaded = served.iter().any(|s| s == &norm || s.ends_with(&fname)) || managed.iter().any(|m| m == &f.path || m == &f.file_name);
            EngineLocalModel {
                id: f.path.clone(),
                name: f.file_name.clone(),
                size_bytes: Some(f.size),
                loaded,
                loaded_as: None,
                quantization: None,
                context_length: None,
                file_name: Some(f.file_name.clone()),
                embedding: fname.contains("embed"),
            }
        })
        .collect())
}

/// Which engines support pull/load/unload from Anvil.
#[tauri::command]
pub fn model_ops_support() -> Vec<ModelOpsSupport> {
    [EngineKind::LmStudio, EngineKind::Ollama, EngineKind::LlamaCpp, EngineKind::MlxLm, EngineKind::LlamaSwap].into_iter().filter_map(model_ops::support).collect()
}

/// Models an engine has on disk, with what is loaded.
#[tauri::command]
pub async fn engine_local_models(state: State<'_, AppState>, kind: EngineKind) -> Result<Vec<EngineLocalModel>> {
    match kind {
        EngineKind::LmStudio => lms_models(&state).await,
        EngineKind::Ollama => ollama_models(&state).await,
        EngineKind::LlamaCpp => llamacpp_models(&state).await,
        EngineKind::MlxLm => crate::mlx_run::local_models(&state).await,
        EngineKind::LlamaSwap => Ok(model_ops::llamaswap_local(&llamaswap(&state).await?.models)),
        _ => Err(Error::Invalid(format!("Anvil cannot list {}'s models yet", kind.display_name()))),
    }
}

#[derive(Serialize, Clone)]
struct PullEvent {
    job: u64,
    kind: &'static str,
    data: PullData,
}

#[derive(Serialize, Clone)]
struct PullData {
    #[serde(rename = "type")]
    kind: &'static str,
    engine: EngineKind,
    model: String,
    status: String,
    downloaded: Option<u64>,
    total: Option<u64>,
}

#[derive(Serialize, Clone)]
struct PullDone {
    job: u64,
    kind: &'static str,
    ok: bool,
    message: String,
    value: Option<String>,
}

/// Pull progress at most about 4 times a second per job (an Ollama pull sends a line per chunk,
/// `lms get` redraws constantly); the final event always goes out, and `job://done` follows.
fn emit_pull(app: &AppHandle, job: u64, engine: EngineKind, model: &str, p: &PullProgress) {
    static LAST: std::sync::Mutex<Vec<(u64, std::time::Instant, String)>> = std::sync::Mutex::new(Vec::new());
    if let Ok(mut last) = LAST.lock() {
        let now = std::time::Instant::now();
        let prev = last.iter().position(|(j, _, _)| *j == job);
        if p.done {
            if let Some(i) = prev {
                last.remove(i);
            }
        } else {
            if let Some(i) = prev {
                let (_, at, _) = &last[i];
                if now.duration_since(*at) < Duration::from_millis(250) {
                    return;
                }
                last.remove(i);
            }
            last.retain(|(_, at, _)| now.duration_since(*at) < Duration::from_secs(3600));
            last.push((job, now, p.status.clone()));
        }
    }
    let _ = app.emit(
        "job://progress",
        PullEvent { job, kind: "download", data: PullData { kind: "pull", engine, model: model.into(), status: p.status.clone(), downloaded: p.downloaded, total: p.total } },
    );
}

/// The command a pull runs, shown before it starts.
#[tauri::command]
pub fn model_pull_command(kind: EngineKind, model: String) -> Result<String> {
    if !model_ops::valid_model_ref(&model) {
        return Err(Error::Invalid(format!("'{model}' is not a model name Anvil can pass on")));
    }
    Ok(match kind {
        EngineKind::LmStudio => format!("lms {}", model_ops::lms_get_args(&model).join(" ")),
        EngineKind::Ollama => format!("POST {}/api/pull {{\"model\":\"{}\"}} (or: ollama pull {})", ollama_url(), model.trim(), model.trim()),
        EngineKind::MlxLm => {
            let repo = model.trim();
            if !anvil_core::library::mlx::valid_repo_id(repo) {
                return Err(Error::Invalid(format!("'{repo}' is not a Hugging Face repo id (owner/name)")));
            }
            format!("Download every file of huggingface.co/{repo} into models/mlx/{repo} (resumable, on the Downloads page)")
        }
        _ => return Err(Error::Invalid(format!("{} downloads models on the Discover page", kind.display_name()))),
    })
}

/// Download a model into an engine as a job. Progress goes out as `job://progress` events of
/// kind `download` (`{type:"pull", downloaded, total, status}`), so the status bar shows it.
#[tauri::command]
pub fn model_pull(app: AppHandle, state: State<'_, AppState>, kind: EngineKind, model: String) -> Result<u64> {
    model_pull_command(kind, model.clone())?;
    let model = model.trim().to_string();
    let lms = if kind == EngineKind::LmStudio { Some(exe_of(&state, kind)?) } else { None };
    let ollama_exe = if kind == EngineKind::Ollama { install::find_installation(kind, &state.store.engines_dir()).path } else { None };
    let (job, cancel) = state.jobs.begin();
    let jobs = state.jobs.clone();
    if kind == EngineKind::MlxLm {
        // The files go through the download queue (resume, pause, progress on Downloads); the
        // job ends once they are queued.
        tauri::async_runtime::spawn(async move {
            let state = app.state::<AppState>();
            let r = crate::mlx_run::queue_download(&app, &state, &model).await;
            jobs.end(job);
            let (ok, message) = match &r {
                Ok(p) if p.queued.is_empty() => (true, format!("{} is already in the models folder", p.repo)),
                Ok(p) => (true, format!("Queued {} files of {} ({:.1} GB) on the Downloads page; the model shows here when they finish", p.queued.len(), p.repo, p.bytes as f64 / 1e9)),
                Err(e) => (false, e.to_string()),
            };
            let _ = app.emit("job://done", PullDone { job, kind: "download", ok, message, value: Some(model.clone()) });
        });
        let _ = cancel;
        return Ok(job);
    }
    tauri::async_runtime::spawn(async move {
        let r: Result<Option<String>> = match kind {
            EngineKind::LmStudio => pull_with_cli(&app, job, kind, &model, lms.unwrap(), model_ops::lms_get_args(&model), cancel).await,
            EngineKind::Ollama => match pull_ollama_http(&app, job, &model, &cancel).await {
                Err(e) if e.to_string().contains("not answering") => match ollama_exe {
                    Some(exe) => pull_with_cli(&app, job, kind, &model, exe, vec!["pull".into(), model.clone()], cancel).await,
                    None => Err(e),
                },
                other => other,
            },
            _ => Err(Error::Invalid("unsupported".into())),
        };
        jobs.end(job);
        let (ok, message) = match &r {
            Ok(_) => (true, format!("{model} is ready in {}", kind.display_name())),
            Err(e) => (false, e.to_string()),
        };
        let _ = app.emit("job://done", PullDone { job, kind: "download", ok, message, value: Some(model.clone()) });
    });
    Ok(job)
}

async fn pull_ollama_http(app: &AppHandle, job: u64, model: &str, cancel: &std::sync::atomic::AtomicBool) -> Result<Option<String>> {
    let mut resp = http()
        .post(format!("{}/api/pull", ollama_url()))
        .json(&serde_json::json!({ "model": model, "stream": true }))
        .send()
        .await
        .map_err(|_| Error::Other(format!("Ollama is not answering on {}", port_text(&ollama_url()))))?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("Ollama answered {}", resp.status())));
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Other("cancelled".into()));
        }
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            if let Some(p) = model_ops::parse_ollama_pull_line(&String::from_utf8_lossy(&line)) {
                if let Some(e) = p.error {
                    return Err(Error::Other(format!("Ollama: {e}")));
                }
                emit_pull(app, job, EngineKind::Ollama, model, &p);
                if p.done {
                    return Ok(Some(model.into()));
                }
            }
        }
    }
    Ok(Some(model.into()))
}

/// Run `exe args`, reading its output a chunk at a time (progress bars redraw with `\r`).
async fn pull_with_cli(app: &AppHandle, job: u64, kind: EngineKind, model: &str, exe: String, args: Vec<String>, cancel: std::sync::Arc<std::sync::atomic::AtomicBool>) -> Result<Option<String>> {
    let app = app.clone();
    let model = model.to_string();
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut cmd = std::process::Command::new(&exe);
        cmd.args(&args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        quiet(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| Error::Other(format!("could not run {}: {e}", short(&exe))))?;
        let mut stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let err_text = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            s
        });
        let mut last = String::new();
        let mut pending = String::new();
        let mut buf = [0u8; 4096];
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Error::Other("cancelled".into()));
            }
            let n = stdout.read(&mut buf).unwrap_or(0);
            if n == 0 {
                break;
            }
            pending.push_str(&String::from_utf8_lossy(&buf[..n]));
            while let Some(pos) = pending.find(['\n', '\r']) {
                let line: String = pending.drain(..=pos).collect();
                if let Some(p) = model_ops::parse_lms_get_line(&line) {
                    last = p.status.clone();
                    emit_pull(&app, job, kind, &model, &p);
                }
            }
        }
        let status = child.wait()?;
        let errs = err_text.join().unwrap_or_default();
        if status.success() {
            Ok(Some(model))
        } else {
            let why = errs.lines().filter(|l| !l.trim().is_empty()).last().map(str::to_string).unwrap_or(last);
            Err(Error::Other(format!("{} {} failed: {why}", short(&exe), args.join(" "))))
        }
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

#[derive(Serialize)]
pub struct ModelActionOutcome {
    pub engine: EngineKind,
    pub model: String,
    /// The server to chat with or benchmark, when known.
    pub base_url: Option<String>,
    pub message: String,
    /// What was run.
    pub command: String,
    /// Nothing was started or loaded: the engine already served the model at `base_url`.
    pub reused: bool,
    /// What else happened, in plain words (a moved port, a server that was already running,
    /// settings that did not apply).
    pub note: Option<String>,
    /// Anvil's run key, for its console and Stop, when Anvil holds a run for it.
    pub key: Option<String>,
}

fn file_name(model: &str) -> String {
    Path::new(model).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_else(|| model.to_string())
}

fn outcome(kind: EngineKind, model: &str, started: StartedEngine, message: String) -> ModelActionOutcome {
    ModelActionOutcome {
        engine: kind,
        model: model.to_string(),
        base_url: Some(started.base_url.clone()),
        message,
        command: started.command.join(" "),
        reused: started.reused,
        note: started.note,
        key: (!started.profile.is_empty()).then_some(started.profile),
    }
}

/// Load a model into an engine through the start guard: `lms load` into the LM Studio server
/// that runs (its server started first when none does), Ollama `keep_alive` on the server that
/// answers, or start llama-server or mlx_lm.server with the file (a quick launch Anvil can stop).
/// A model the engine already serves is used as it is (`reused`). `port` and `replace` come from
/// "Use port N" and "Replace" after a refusal; MLX-LM replaces the MLX server Anvil started
/// unless told otherwise (unified memory holds one model well).
#[tauri::command]
pub async fn model_load(app: AppHandle, state: State<'_, AppState>, kind: EngineKind, model: String, context: Option<u64>, port: Option<u16>, replace: Option<bool>, own_server: Option<bool>) -> Result<ModelActionOutcome> {
    match kind {
        EngineKind::LmStudio => {
            if !model_ops::valid_model_ref(&model) {
                return Err(Error::Invalid(format!("'{model}' is not an LM Studio model key")));
            }
            let profile = crate::commands::quick_profile(&state, kind, Some(model.clone()), port, context, None);
            let opts = crate::commands::StartOpts { replace: replace.unwrap_or(false), lms_load_args: Some(model_ops::lms_load_args(&model, context)), ..Default::default() };
            let started = crate::commands::resolve_and_start(&app, &state, &profile, opts).await?;
            let message = if started.reused {
                started.note.clone().unwrap_or_else(|| format!("{model} is already loaded in LM Studio"))
            } else {
                format!("{model} is loaded in LM Studio on {}", port_text(&started.base_url))
            };
            Ok(outcome(kind, &model, started, message))
        }
        EngineKind::Ollama => {
            if !model_ops::valid_model_ref(&model) {
                return Err(Error::Invalid(format!("'{model}' is not an Ollama tag")));
            }
            // Ollama is one server per machine: load into the one that answers, never start a second.
            let detected = sweep(&state).await?;
            let Some(server) = detected.iter().find(|s| s.running && s.kind == EngineKind::Ollama) else {
                return Err(Error::Other(format!("Ollama is not running (nothing answers on {}): Launch it on its card, or open the Ollama app, first", port_text(&ollama_url()))));
            };
            let base = server.base_url.clone();
            let at = port_text(&base);
            let loaded = server.models.iter().find(|m| m.loaded && !m.embedding && anvil_core::engines::start_guard::same_model(EngineKind::Ollama, &m.id, &model));
            // Asked with a context it was not loaded with, Ollama loads it again with that one.
            if let Some(m) = loaded.filter(|m| context.is_none_or(|c| m.context_length.is_none_or(|l| l == c))) {
                let note = format!("{model} is already loaded in Ollama on {at}; nothing new was loaded.");
                return Ok(ModelActionOutcome { engine: kind, model: m.id.clone(), base_url: Some(base), message: note.clone(), command: String::new(), reused: true, note: Some(note), key: None });
            }
            let body = model_ops::ollama_load_body(&model, context);
            let r = http()
                .post(format!("{base}/api/generate"))
                .json(&body)
                .timeout(Duration::from_secs(900))
                .send()
                .await
                .map_err(|_| Error::Other(format!("Ollama stopped answering on {at}")))?;
            if !r.status().is_success() {
                return Err(Error::Http(format!("Ollama answered {}: {}", r.status(), r.text().await.unwrap_or_default().chars().take(200).collect::<String>())));
            }
            Ok(ModelActionOutcome {
                engine: kind,
                model: model.clone(),
                base_url: Some(base),
                message: format!("{model} is loaded in Ollama on {at} (kept for 30 minutes)"),
                command: model_ops::load_steps(kind, &model, context).unwrap_or_default().join("; "),
                reused: false,
                note: None,
                key: None,
            })
        }
        EngineKind::LlamaCpp | EngineKind::MlxLm => {
            let profile = crate::commands::quick_profile(&state, kind, Some(model.clone()), port, context, None);
            let replace = replace.unwrap_or(kind == EngineKind::MlxLm);
            // A port the user chose ("Use port N") means a server of its own; so does a benchmark.
            let own_server = own_server.unwrap_or(false) || port.is_some();
            let started = crate::commands::resolve_and_start(&app, &state, &profile, crate::commands::StartOpts { replace, own_server, ..Default::default() }).await?;
            let name = file_name(&model);
            let message = if started.reused {
                started.note.clone().unwrap_or_else(|| format!("{name} is already being served"))
            } else if kind == EngineKind::LlamaCpp && started.pid.is_none() {
                started.note.clone().unwrap_or_else(|| format!("{name} is loading in the llama.cpp router on {}", port_text(&started.base_url)))
            } else if kind == EngineKind::MlxLm {
                format!("MLX-LM is starting with {name} on {}; the first start reads the whole model into memory", port_text(&started.base_url))
            } else {
                format!("llama.cpp is starting with {name} on {}", port_text(&started.base_url))
            };
            Ok(outcome(kind, &model, started, message))
        }
        EngineKind::LlamaSwap => {
            let server = llamaswap(&state).await?;
            let base = server.base_url.clone();
            let at = port_text(&base);
            if server.models.iter().any(|m| m.loaded && m.id == model) {
                let note = format!("{model} is already running in llama-swap on {at}; nothing new was loaded.");
                return Ok(ModelActionOutcome { engine: kind, model: model.clone(), base_url: Some(base), message: note.clone(), command: String::new(), reused: true, note: Some(note), key: None });
            }
            let url = model_ops::llamaswap_load_url(&base, &model);
            let r = llamaswap_req(&state, reqwest::Method::GET, &url, &base).timeout(Duration::from_secs(900)).send().await.map_err(|_| Error::Other(format!("llama-swap stopped answering on {at}")))?;
            if !r.status().is_success() {
                return Err(Error::Http(format!("llama-swap answered {}: {}", r.status(), r.text().await.unwrap_or_default().chars().take(200).collect::<String>())));
            }
            Ok(ModelActionOutcome { engine: kind, model: model.clone(), base_url: Some(base), message: format!("{model} is running in llama-swap on {at}"), command: format!("GET {url}"), reused: false, note: None, key: None })
        }
        _ => Err(Error::Invalid(format!("Anvil cannot load models into {} yet", kind.display_name()))),
    }
}

/// Unload a model: `lms unload`, Ollama `keep_alive: 0`, or stop the llama-server or
/// mlx_lm.server Anvil started with it.
#[tauri::command]
pub async fn model_unload(app: AppHandle, state: State<'_, AppState>, kind: EngineKind, model: String) -> Result<ModelActionOutcome> {
    let done = |message: String, command: &str| ModelActionOutcome { engine: kind, model: model.clone(), base_url: None, message, command: command.to_string(), reused: false, note: None, key: None };
    match kind {
        EngineKind::LmStudio => {
            if !model_ops::valid_model_ref(&model) {
                return Err(Error::Invalid(format!("'{model}' is not an LM Studio identifier")));
            }
            let args = model_ops::lms_unload_args(&model);
            run_cli(exe_of(&state, kind)?, args.clone(), Duration::from_secs(60)).await?;
            state.running.forget_loaded(&model);
            Ok(done(format!("{model} is unloaded"), &format!("lms {}", args.join(" "))))
        }
        EngineKind::Ollama => {
            if !model_ops::valid_model_ref(&model) {
                return Err(Error::Invalid(format!("'{model}' is not an Ollama tag")));
            }
            let base = ollama_base(&state).await;
            let body = serde_json::json!({ "model": model, "keep_alive": 0, "prompt": "" });
            http().post(format!("{base}/api/generate")).json(&body).timeout(Duration::from_secs(60)).send().await?.error_for_status()?;
            Ok(done(format!("{model} is unloaded from Ollama"), &format!("POST /api/generate {{\"model\":\"{model}\",\"keep_alive\":0}}")))
        }
        EngineKind::LlamaCpp | EngineKind::MlxLm => {
            let server = if kind == EngineKind::LlamaCpp { "llama-server" } else { "mlx_lm.server" };
            let rec = state
                .running
                .records()
                .into_iter()
                .filter(|r| r.is_live() && r.engine == kind && (r.pid.is_some() || !r.loaded.is_empty()))
                // A profile in the llama.cpp router is named by its router id.
                .find(|r| r.loaded.iter().any(|id| id == &model) || r.profile.as_ref().is_some_and(|p| anvil_core::engines::start_guard::expected_ids(p).iter().any(|id| anvil_core::engines::start_guard::same_model(kind, id, &model))));
            let Some(rec) = rec else {
                // A model in Anvil's router that a tool loaded on demand: unload it there.
                if kind == EngineKind::LlamaCpp {
                    if let Some(base) = crate::router_run::running_base(&state).await {
                        crate::router_run::unload(&state, &base, &model).await?;
                        return Ok(done(format!("\"{model}\" is unloaded from the llama.cpp router; the router keeps running"), &format!("POST {base}/models/unload")));
                    }
                }
                return Err(Error::Other(format!("This {server} was not started by Anvil; stop it where it was started")));
            };
            let out = crate::commands::stop_run(&app, &state, &rec.key).await?;
            Ok(done(out.message, &format!("stop {server}")))
        }
        EngineKind::LlamaSwap => {
            let base = llamaswap(&state).await?.base_url;
            let url = model_ops::llamaswap_unload_url(&base, &model);
            llamaswap_req(&state, reqwest::Method::POST, &url, &base).timeout(Duration::from_secs(60)).send().await?.error_for_status()?;
            Ok(done(format!("{model} is stopped in llama-swap; it starts again on its next request"), &format!("POST {url}")))
        }
        _ => Err(Error::Invalid(format!("Anvil cannot unload models from {} yet", kind.display_name()))),
    }
}

/// Anvil's own llama.cpp run that serves `model` at `base_url`, with the profile it was started
/// from. `None` for a server Anvil did not start.
fn own_llama_run(state: &AppState, base_url: &str, model: &str) -> Option<(ManagedRecord, Profile)> {
    use anvil_core::engines::start_guard::{expected_ids, same_model};
    state
        .running
        .records()
        .into_iter()
        .filter(|r| r.is_live() && r.engine == EngineKind::LlamaCpp && anvil_core::engines::runstate::same_endpoint(&r.base_url, base_url))
        .filter_map(|r| r.profile.clone().map(|p| (r, p)))
        .find(|(r, p)| r.loaded.iter().any(|id| id == model) || (r.pid.is_some() && expected_ids(p).iter().any(|id| same_model(EngineKind::LlamaCpp, id, model))))
}

/// The vision file that would let a running model read pictures (`library::vision`), for a model
/// Anvil started and whose profile leaves the vision projector on Auto.
#[tauri::command]
pub async fn chat_vision_file(state: State<'_, AppState>, base_url: String, model: String) -> Result<Option<VisionFile>> {
    let Some((_, profile)) = own_llama_run(&state, &base_url, &model) else { return Ok(None) };
    if profile.mmproj_choice() != anvil_core::profiles::Mmproj::Auto {
        return Ok(None);
    }
    let files = crate::commands::library_files_async(&state, &state.store.settings()?).await;
    let Some(path) = crate::router_run::model_path(&profile, &files) else { return Ok(None) };
    let (root, dir) = (state.store.root.clone(), state.store.models_dir());
    tokio::task::spawn_blocking(move || anvil_core::library::vision::for_model(&path, &dir, &anvil_core::library::hub::load(&root))).await.map_err(|e| Error::Other(e.to_string()))
}

/// Stop the run that serves `model` and start it again from the same profile, so it takes a
/// vision file that was put beside the model meanwhile.
#[tauri::command]
pub async fn chat_model_reload(app: AppHandle, state: State<'_, AppState>, base_url: String, model: String) -> Result<StartedEngine> {
    let (rec, profile) = own_llama_run(&state, &base_url, &model).ok_or_else(|| Error::Other("Anvil did not start this model; load it again where it was started".into()))?;
    let own_server = rec.pid.is_some();
    crate::commands::stop_run(&app, &state, &rec.key).await?;
    for id in &rec.loaded {
        if !crate::router_run::wait_unloaded(&state, &rec.base_url, id).await {
            return Err(Error::Other(format!("\"{id}\" is still being unloaded from the llama.cpp router; try again in a moment")));
        }
    }
    crate::commands::resolve_and_start(&app, &state, &profile, crate::commands::StartOpts { own_server, ..Default::default() }).await
}

/// A target named only by its file name (from a suggestion or Discover) gets its library path.
async fn resolve_target(state: &State<'_, AppState>, mut target: RunTarget) -> RunTarget {
    if target.path.is_none() {
        if let Some(name) = target.file_name.clone() {
            if let Ok(files) = crate::commands::library_scan(state.clone()).await {
                target.path = files.into_iter().find(|f| f.file_name.eq_ignore_ascii_case(&name)).map(|f| f.path);
            }
        }
    }
    target
}

fn installed_kinds(state: &AppState) -> Vec<EngineKind> {
    let dir = state.store.engines_dir();
    [EngineKind::LmStudio, EngineKind::LlamaCpp, EngineKind::Ollama, EngineKind::MlxLm].into_iter().filter(|k| install::find_installation(*k, &dir).installed).collect()
}

/// What "Run this model" would do, without doing it: the engine, the exact commands (for
/// llama.cpp and MLX-LM the line the start spawns, on the port the start guard would use) and
/// the guard's decision (start, already served, or refused with a free port).
#[tauri::command]
pub async fn model_run_plan(state: State<'_, AppState>, target: RunTarget) -> Result<Option<RunPlan>> {
    let target = resolve_target(&state, target).await;
    let installed = installed_kinds(&state);
    let lms = if installed.contains(&EngineKind::LmStudio) { lms_models(&state).await.unwrap_or_default() } else { vec![] };
    let ollama = if target.ollama_tag().is_some() && installed.contains(&EngineKind::Ollama) {
        ollama_models(&state).await.unwrap_or_default()
    } else {
        vec![]
    };
    let dir = state.store.engines_dir();
    let program = |kind: EngineKind| install::find_installation(kind, &dir).path.unwrap_or_else(|| anvil_core::profiles::default_program(kind).to_string());
    let serve = |kind: EngineKind, model: &str| {
        let port = target.port.unwrap_or_else(|| anvil_core::engines::start_guard::default_start_port(kind));
        let p = crate::commands::quick_profile(&state, kind, Some(model.to_string()), Some(port), None, None).with_auto_mmproj(None);
        model_ops::serve_line(&program(kind), &p, None).ok().map(|l| (l, port))
    };
    let Some(mut plan) = model_ops::plan_run(&target, &installed, &lms, &ollama, &serve) else { return Ok(None) };
    if matches!(plan.engine, EngineKind::LlamaCpp | EngineKind::MlxLm) {
        let profile = crate::commands::quick_profile(&state, plan.engine, Some(plan.model.clone()), target.port, None, None);
        // llama.cpp into the router: its steps and decision (what model_run does without a port).
        if plan.engine == EngineKind::LlamaCpp && target.port.is_none() && !target.replace {
            if let Some(rp) = crate::router_run::plan(&state, &profile).await {
                plan.port = match &rp.decision {
                    StartDecision::Start { port, .. } => Some(*port),
                    StartDecision::Load { base_url, .. } => anvil_core::engines::start_guard::port_of(base_url),
                    _ => None,
                };
                plan.steps = rp.steps;
                plan.decision = Some(rp.decision);
                return Ok(Some(plan));
            }
        }
        let pf = crate::engine_guard::preflight(&state, &profile, target.replace || plan.engine == EngineKind::MlxLm).await?;
        match &pf.decision {
            StartDecision::Start { port, .. } | StartDecision::Replace { port, .. } => {
                // The start passes a projector found beside the model (vision on); show it.
                let mut p = profile.with_auto_mmproj(None);
                p.port = Some(*port);
                plan.steps = vec![model_ops::serve_line(&program(plan.engine), &p, None)?];
                plan.port = Some(*port);
            }
            StartDecision::Reuse { base_url, .. } => {
                plan.steps = vec![];
                plan.port = anvil_core::engines::start_guard::port_of(base_url);
            }
            StartDecision::Load { .. } | StartDecision::Refuse { .. } => {}
        }
        plan.decision = Some(pf.decision);
    }
    Ok(Some(plan))
}

/// Run a model with the engine `model_run_plan` picks: load it (pulling or linking first when
/// needed) and return where to reach it. llama.cpp and MLX-LM go through the start guard with
/// the same quick profile the plan showed.
#[tauri::command]
pub async fn model_run(app: AppHandle, state: State<'_, AppState>, target: RunTarget) -> Result<ModelActionOutcome> {
    let target = resolve_target(&state, target).await;
    let plan = model_run_plan(state.clone(), target.clone())
        .await?
        .ok_or_else(|| Error::Invalid("No installed engine can run this model: install llama.cpp, LM Studio or Ollama on the Engines page".into()))?;
    // Not asked to replace: each engine's own default, as the plan showed it (MLX-LM replaces
    // Anvil's own server, the others ask first).
    let (port, replace) = (target.port, target.replace.then_some(true));
    match plan.engine {
        EngineKind::LmStudio if plan.steps.is_empty() => {
            let note = plan.reason.clone();
            Ok(ModelActionOutcome { engine: plan.engine, model: plan.model.clone(), base_url: None, message: plan.reason, command: String::new(), reused: true, note: Some(note), key: None })
        }
        EngineKind::LmStudio if target.path.as_deref() == Some(plan.model.as_str()) => {
            // A library file LM Studio does not have yet: link it into its folder, then find its key.
            crate::commands::model_expose(plan.model.clone(), EngineKind::LmStudio, false)?;
            let file = Path::new(&plan.model).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
            let key = lms_models(&state)
                .await?
                .into_iter()
                .find(|m| m.file_name.as_deref().map(|f| f.eq_ignore_ascii_case(&file)).unwrap_or(false))
                .map(|m| m.id)
                .ok_or_else(|| Error::Other(format!("LM Studio does not list {file} yet; open its My Models page once, then try again")))?;
            model_load(app, state, EngineKind::LmStudio, key, None, port, replace, None).await
        }
        EngineKind::Ollama => {
            let known = ollama_models(&state).await.unwrap_or_default().iter().any(|m| m.id == plan.model || m.id == format!("{}:latest", plan.model));
            if !known {
                return Err(Error::Invalid(format!("Pull {} first (Engines > Ollama > Models)", plan.model)));
            }
            model_load(app, state, EngineKind::Ollama, plan.model, None, port, replace, None).await
        }
        kind => model_load(app, state, kind, plan.model, None, port, replace, None).await,
    }
}
