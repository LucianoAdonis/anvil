//! The llama.cpp router Anvil runs (`anvil_core::engines::router`): one `llama-server` in
//! router mode on 9931 (or the next free port) that serves every llama.cpp profile by name. A
//! llama.cpp start goes here first (`try_start`); it falls back to a server of its own when the
//! profile asks for one, a benchmark starts it, the build has no router mode, the router is off
//! in Settings, or the profile holds something a preset cannot (`router::entry_for`).
//!
//! The preset file is rewritten from the saved llama.cpp profiles plus what was started this
//! session without a saved profile (quick launches, unsaved edits) before the router starts and
//! before every load, and the router reads it again (`GET /models?reload=1`). A profile loaded
//! into the router is a run of its own in Anvil with no process (`pid` none, `loaded` = its
//! id): Stop unloads it and leaves the router running. Stopping the router ends every model in it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anvil_core::engines::flags::{HelpFlags, LlamaNames};
use anvil_core::engines::router::{self, LoadAnswer, ModelState, RouterEntry, RouterModel, ROUTER_KEY};
use anvil_core::engines::{detect, install, start_guard, EngineKind};
use anvil_core::profiles::{is_quick_run_key, Profile};
use anvil_core::{Error, Result};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::engines_run::StartedEngine;
use crate::AppState;

/// How long the router may take to answer `/health` after it is spawned.
const ROUTER_READY: Duration = Duration::from_secs(30);

/// Entries started this session that are not saved profiles, by id (they win over a saved
/// profile with the same id).
fn extras() -> &'static Mutex<BTreeMap<String, RouterEntry>> {
    static EXTRAS: std::sync::OnceLock<Mutex<BTreeMap<String, RouterEntry>>> = std::sync::OnceLock::new();
    EXTRAS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn client() -> reqwest::Client {
    detect::loopback_client(Duration::from_secs(10))
}

/// The API key Anvil keeps for the router at `base` (Settings: require a key), if any.
fn router_key(state: &AppState, base: &str) -> Option<String> {
    crate::engine_extras::key_for(state, base)
}

/// A request to the router, with its key when it has one.
fn req(state: &AppState, method: reqwest::Method, url: String, base: &str) -> reqwest::RequestBuilder {
    let r = client().request(method, url);
    match router_key(state, base) {
        Some(k) => r.bearer_auth(k),
        None => r,
    }
}

/// Serialises writes of the preset file with the router's reload of it, so the router never
/// reads a file another writer is halfway through.
fn preset_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    &LOCK
}

fn llama_exe(state: &AppState) -> Option<PathBuf> {
    install::find_installation(EngineKind::LlamaCpp, &state.store.engines_dir()).path.map(PathBuf::from)
}

async fn help_of(exe: &Path) -> Option<HelpFlags> {
    let exe = exe.to_path_buf();
    tokio::task::spawn_blocking(move || crate::llama_help::read(&exe)).await.ok().flatten()
}

pub(crate) fn preset_path(state: &AppState) -> PathBuf {
    state.store.root.join(router::PRESET_FILE)
}

/// A router's models report their trained context; give the ones from Anvil's preset file the
/// context the router runs them with, so Running now, the status bar and Optimize show that.
pub(crate) fn fix_contexts(state: &AppState, detected: &mut [anvil_core::engines::EngineStatus]) {
    if !detected.iter().any(start_guard::is_router_status) {
        return;
    }
    let Ok(ini) = std::fs::read_to_string(preset_path(state)) else { return };
    let contexts = router::preset_contexts(&ini);
    for s in detected.iter_mut().filter(|s| start_guard::is_router_status(s)) {
        for m in s.models.iter_mut() {
            if let Some(c) = contexts.get(&m.id) {
                m.context_length = Some(*c);
            }
        }
    }
}

/// The model file a llama.cpp profile names: its path, or a library file by that name.
pub(crate) fn model_path(p: &Profile, files: &[anvil_core::library::scan::LibraryFile]) -> Option<String> {
    if Path::new(&p.model).is_file() {
        return Some(p.model.clone());
    }
    files.iter().find(|f| f.file_name == p.model).map(|f| f.path.clone())
}

/// The profile as the router runs it: an Auto context is pinned (`router::pinned_context`) so
/// the model leaves room for the others. The saved profile is not changed.
fn as_routed(store: &anvil_core::store::Store, p: &Profile, path: &str) -> Profile {
    if p.context.is_some() {
        return p.clone();
    }
    let file = Path::new(path);
    let trained = anvil_core::library::gguf::read_gguf_header(file).ok().and_then(|i| i.context_length);
    let share = store.settings().ok().and_then(|s| s.unified_gpu_share);
    let fits = anvil_core::library::fit::quick_launch_context_for(file, &crate::commands::quick_launch_budget(share), p.parallel).is_some();
    Profile { context: Some(router::pinned_context(trained, fits)), ..p.clone() }
}

/// The run key and router id of a profile.
fn key_and_id(p: &Profile, path: &str) -> (String, String) {
    if is_quick_run_key(&p.name) {
        let id = router::quick_id(path);
        (router::quick_key(&id), id)
    } else {
        (p.name.clone(), router::model_id(&p.name))
    }
}

/// A saved profile that cannot go into the router, and why.
#[derive(Serialize, Clone, Debug)]
pub struct Skipped {
    pub name: String,
    pub reason: String,
}

/// The preset entries from the saved llama.cpp profiles and this session's extras, every
/// router name unique (`router::dedupe`), the global `[*]` options, and the saved profiles left
/// out. Reads the library and GGUF headers: call it from a blocking thread.
fn compute_presets(store: &anvil_core::store::Store, help: Option<&HelpFlags>) -> Result<(Vec<RouterEntry>, Vec<(String, String)>, Vec<Skipped>)> {
    let names = LlamaNames::from_help(help);
    let settings = store.settings()?;
    let files = crate::commands::library_files_in(store, &settings);
    let mut entries = Vec::new();
    let mut skipped = Vec::new();
    for p in store.profiles().unwrap_or_default().into_iter().filter(|p| p.engine == EngineKind::LlamaCpp) {
        if p.own_server {
            skipped.push(Skipped { name: p.name.clone(), reason: "it asks for its own server".into() });
            continue;
        }
        let Some(path) = model_path(&p, &files) else {
            skipped.push(Skipped { name: p.name.clone(), reason: "its model file was not found".into() });
            continue;
        };
        let (key, id) = key_and_id(&p, &path);
        match router::entry_for(&as_routed(store, &p, &path), &key, &id, &path, names, help) {
            Ok(e) => entries.push(e),
            Err(reason) => skipped.push(Skipped { name: p.name.clone(), reason }),
        }
    }
    entries.extend(extras().lock().unwrap().values().cloned());
    let (entries, clashes) = router::dedupe(entries);
    skipped.extend(clashes.into_iter().map(|(name, reason)| Skipped { name, reason }));
    let hw = anvil_core::hardware::detect_cached();
    let unified = anvil_core::library::fit::memory_budget(&hw, settings.unified_gpu_share).unified;
    let global = settings.llamacpp_router_options.global_options(help, router::default_cache_ram(unified, hw.ram_total_bytes / (1024 * 1024)));
    Ok((entries, global, skipped))
}

/// `compute_presets` off the async runtime.
async fn presets(state: &AppState, help: Option<&HelpFlags>) -> Result<(Vec<RouterEntry>, Vec<(String, String)>, Vec<Skipped>)> {
    let store = state.store.clone();
    let help = help.cloned();
    tokio::task::spawn_blocking(move || compute_presets(&store, help.as_ref())).await.map_err(|e| Error::Other(e.to_string()))?
}

/// Write the preset file (when its content changed: through a temporary file renamed over it,
/// so a reader never sees half of it) and, when `reload` names a running router and the file
/// changed, have that router read it again, all under `preset_lock`. Returns the entries
/// written and the saved profiles left out.
async fn write_presets(state: &AppState, help: Option<&HelpFlags>, reload: Option<&str>) -> Result<(Vec<RouterEntry>, Vec<Skipped>)> {
    let (entries, global, skipped) = presets(state, help).await?;
    let text = router::preset_ini_with(&entries, &global);
    let _w = preset_lock().lock().await;
    let path = preset_path(state);
    if std::fs::read_to_string(&path).ok().as_deref() != Some(text.as_str()) {
        let tmp = path.with_extension("ini.tmp");
        std::fs::write(&tmp, &text)?;
        std::fs::rename(&tmp, &path)?;
        if let Some(base) = reload {
            let _ = models(state, base, true).await;
        }
    }
    Ok((entries, skipped))
}

/// Whether a llama.cpp router answers at `base`: `/props` says `"role": "router"` (any 200 from
/// `/health` could be another server that took the port).
async fn is_router_at(state: &AppState, base: &str) -> bool {
    match req(state, reqwest::Method::GET, format!("{base}/props"), base).timeout(Duration::from_secs(2)).send().await {
        Ok(r) if r.status().is_success() => router::is_router_props(&r.text().await.unwrap_or_default()),
        _ => false,
    }
}

/// The router's base URL when Anvil runs one and it answers.
pub(crate) async fn running_base(state: &AppState) -> Option<String> {
    let rec = state.running.live_record(ROUTER_KEY)?;
    is_router_at(state, &rec.base_url).await.then_some(rec.base_url)
}

/// `GET /models` of the router, `reload` reading the preset file again first.
async fn models(state: &AppState, base: &str, reload: bool) -> Result<Vec<RouterModel>> {
    let url = if reload { format!("{base}/models?reload=1") } else { format!("{base}/models") };
    let body = req(state, reqwest::Method::GET, url, base).send().await?.error_for_status()?.text().await?;
    router::parse_models(&body)
}

/// The router's API key for `base` (Settings: require a key): the stored one, or a new one
/// stored now. `None` when no key is wanted.
fn ensure_key(state: &AppState, base: &str, want: bool) -> Result<Option<String>> {
    if !want {
        return Ok(None);
    }
    if let Some(k) = router_key(state, base) {
        return Ok(Some(k));
    }
    let key = format!("anvil-{}", uuid::Uuid::new_v4().simple());
    anvil_core::secrets::KeyStore::open(&state.store.root).set(base, &key)?;
    Ok(Some(key))
}

/// The port the router takes: the one from Settings or 9931, else (unless Settings says strict)
/// the next free one. Ports of Anvil's own live runs count as taken even before their server
/// binds. `Err` says why there is none.
fn router_port(state: &AppState, rs: &router::RouterSettings) -> std::result::Result<u16, String> {
    let preferred = rs.port.unwrap_or_else(|| start_guard::default_start_port(EngineKind::LlamaCpp));
    let taken: Vec<u16> = state.running.records().iter().filter(|r| r.is_live()).filter_map(|r| start_guard::port_of(&r.base_url)).collect();
    if !taken.contains(&preferred) && crate::engine_guard::port_takes_a_server(preferred) {
        return Ok(preferred);
    }
    if rs.strict_port {
        return Err(format!(":{preferred} is taken, and Settings keeps the llama.cpp router on that port; stop what uses it, or let the router move"));
    }
    start_guard::next_free_port(preferred + 1, 100, &taken, crate::engine_guard::port_takes_a_server).ok_or_else(|| "no free port for the llama.cpp router".to_string())
}

/// Start the router unless Anvil already runs one; its base URL. Writes the preset file first.
pub(crate) async fn ensure_router(app: &AppHandle, state: &State<'_, AppState>) -> Result<String> {
    let exe = llama_exe(state).ok_or_else(|| Error::Other("llama.cpp is not installed".into()))?;
    let help = help_of(&exe).await;
    if !router::supports_router(help.as_ref()) {
        return Err(Error::Other("this llama.cpp build has no router mode (--models-preset); update llama.cpp on the Engines page".into()));
    }
    let rs = state.store.settings()?.llamacpp_router_options;
    let problems = rs.validate(help.as_ref());
    if !problems.is_empty() {
        return Err(Error::Invalid(format!("the llama.cpp router settings need a fix: {}", problems.join("; "))));
    }
    let turn = state.running.start_lock.lock().await;
    if let Some(rec) = state.running.live_record(ROUTER_KEY) {
        drop(turn);
        write_presets(state, help.as_ref(), Some(&rec.base_url)).await?;
        if wait_ready(state, &rec.base_url, ROUTER_READY).await {
            return Ok(rec.base_url);
        }
        return Err(Error::Other(format!("the llama.cpp router Anvil started on {} does not answer; stop it and start again", rec.base_url)));
    }
    write_presets(state, help.as_ref(), None).await?;
    // A router Anvil did not start (an earlier Anvil that was killed before 0.7 kept its runs,
    // or `llama service`) on the preferred port: a second one beside it would load every model
    // twice.
    let preferred = rs.port.unwrap_or_else(|| start_guard::default_start_port(EngineKind::LlamaCpp));
    let preferred_url = start_guard::local_url(preferred);
    if is_router_at(state, &preferred_url).await {
        return Err(Error::Other(format!(
            "a llama.cpp router Anvil did not start already runs on :{preferred} (left from an earlier session, or llama.cpp's own service). Stop it (or add {preferred_url} as a server in Settings and switch Anvil's router off), so models are not loaded twice."
        )));
    }
    let port = router_port(state, &rs).map_err(Error::Other)?;
    let base = start_guard::local_url(port);
    let key = ensure_key(state, &base, rs.api_key)?;
    let args = router::router_args(&preset_path(state).to_string_lossy(), port, help.as_ref(), &rs);
    let (app2, running, exe2) = (app.clone(), state.running.clone(), exe.to_string_lossy().to_string());
    let started = tokio::task::spawn_blocking(move || running.start_router(&app2, &exe2, args, port, key)).await.map_err(|e| Error::Other(e.to_string()))??;
    drop(turn);
    if !wait_ready(state, &started.base_url, ROUTER_READY).await {
        let lines = state.running.logs(ROUTER_KEY);
        let hint = anvil_core::engines::runstate::crash_hint(&lines).map(|h| format!(" {h}")).unwrap_or_default();
        if state.running.live_record(ROUTER_KEY).is_none() {
            return Err(Error::Other(format!("the llama.cpp router exited right after it started.{hint} Its console has the details.")));
        }
        return Err(Error::Other(format!("the llama.cpp router did not answer within {} seconds.{hint} Its console has the details.", ROUTER_READY.as_secs())));
    }
    Ok(started.base_url)
}

/// Wait until the router at `base` answers as a router; false after `within`, or at once when
/// Anvil's router process has exited (a bad preset key, a broken build).
async fn wait_ready(state: &AppState, base: &str, within: Duration) -> bool {
    let until = Instant::now() + within;
    loop {
        if is_router_at(state, base).await {
            return true;
        }
        if Instant::now() >= until || state.running.live_record(ROUTER_KEY).is_none() {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// What a llama.cpp start does.
pub(crate) enum Routed {
    /// Loaded (or loading) in the router.
    Started(StartedEngine),
    /// Start it on a server of its own; why, in plain words, when the user did not ask for it
    /// (empty when they did).
    OwnServer(String),
}

/// Load a llama.cpp profile into the router (starting the router when needed), or say why it
/// gets a server of its own. `own_server`: the caller asks for one (benchmarks).
pub(crate) async fn try_start(app: &AppHandle, state: &State<'_, AppState>, profile: &Profile, own_server: bool) -> Result<Routed> {
    if profile.engine != EngineKind::LlamaCpp || profile.name == ROUTER_KEY || profile.model.trim().is_empty() {
        return Ok(Routed::OwnServer(String::new()));
    }
    let Some(exe) = llama_exe(state) else { return Ok(Routed::OwnServer(String::new())) };
    let help = help_of(&exe).await;
    let settings = state.store.settings()?;
    if let Some(why) = router::own_server_reason(profile, own_server, settings.llamacpp_router, router::supports_router(help.as_ref())) {
        // What the user chose needs no explanation on the start; a fallback does.
        let chosen = own_server || profile.own_server || !settings.llamacpp_router;
        return Ok(Routed::OwnServer(if chosen { String::new() } else { why }));
    }
    let files = crate::commands::library_files(state, &settings);
    let path = model_path(profile, &files).ok_or_else(|| Error::Other(format!("{} was not found in the library", start_guard::short_model(&profile.model))))?;
    let (key, id) = key_and_id(profile, &path);
    let routed = as_routed(&state.store, profile, &path);
    let pinned = profile.context.is_none().then_some(routed.context).flatten();
    let entry = match router::entry_for(&routed, &key, &id, &path, LlamaNames::from_help(help.as_ref()), help.as_ref()) {
        Ok(e) => e,
        Err(why) => return Ok(Routed::OwnServer(why)),
    };
    if state.running.is_starting(&key) {
        return Err(Error::Other(format!("{id} is already loading; wait for it")));
    }
    // A live server of its own under the same key: loading into the router would drop Anvil's
    // handle on that process and leave it running with its model and port (orphaned).
    if let Some(live) = state.running.live_record(&key).filter(|r| r.pid.is_some()) {
        let port = start_guard::port_of(&live.base_url).map(|p| format!(" on :{p}")).unwrap_or_default();
        return Err(Error::Invalid(format!("{} runs on a server of its own{port}. Stop it first; the next Start loads it into the router.", profile.name)));
    }
    let _claim = state.running.claim(std::slice::from_ref(&key))?;
    {
        let saved = state.store.profiles().unwrap_or_default().into_iter().find(|p| p.name == profile.name);
        let mut ex = extras().lock().unwrap();
        if saved.as_ref() == Some(profile) {
            ex.remove(&id);
        } else {
            ex.insert(id.clone(), entry.clone());
        }
    }
    let base = ensure_router(app, state).await?;
    let before = models(state, &base, false).await.unwrap_or_default();
    let in_memory = before.iter().any(|m| m.id == id && m.state.in_memory());
    let port = start_guard::port_of(&base).unwrap_or(9931);
    let pinned_note = pinned.map(|c| format!(" Its context is Auto, so the router runs it at {c} tokens to leave room for other models; set a context in the profile to change that.")).unwrap_or_default();
    let tools = format!("Every tool uses {base}/v1 with model \"{id}\".{pinned_note}");
    if in_memory {
        let note = format!("\"{id}\" is already loaded in the llama.cpp router on :{port}; nothing new was loaded. {tools}");
        let mut started = state.running.routed(app, &key, profile, &base, &id, Some(note));
        started.reused = true;
        return Ok(Routed::Started(started));
    }
    let r = req(state, reqwest::Method::POST, format!("{base}/models/load"), &base).json(&serde_json::json!({ "model": id })).send().await?;
    let status = r.status().as_u16();
    let body = r.text().await.unwrap_or_default();
    let note = match router::load_answer(status, &body) {
        LoadAnswer::Loading => format!("Loading \"{id}\" into the llama.cpp router on :{port}. {tools}"),
        LoadAnswer::AlreadyRunning => format!("\"{id}\" was already loading in the llama.cpp router on :{port}. {tools}"),
        LoadAnswer::NotFound => {
            // Left out of the preset file: say why here, not only on the Engines page.
            let left = presets(state, help.as_ref()).await.map(|(_, _, skipped)| skipped).unwrap_or_default();
            if let Some(s) = left.into_iter().find(|s| s.name == key) {
                return Err(Error::Invalid(format!("the llama.cpp router cannot take \"{id}\": {}", s.reason)));
            }
            return Err(Error::Other(format!("the llama.cpp router on :{port} has no model \"{id}\"; its console says why it skipped the preset")));
        }
        LoadAnswer::Failed(e) => return Err(Error::Other(e)),
    };
    Ok(Routed::Started(state.running.routed(app, &key, profile, &base, &id, Some(note))))
}

/// What a start of `profile` would do in the router: the decision the preflight line shows and
/// the steps previews show (the router's command line when it is not running yet, then the load).
pub(crate) struct RouterPlan {
    pub decision: anvil_core::engines::start_guard::StartDecision,
    pub steps: Vec<String>,
}

/// The router plan for `profile`, or `None` when it gets a server of its own. Nothing is written
/// or started.
pub(crate) async fn plan(state: &State<'_, AppState>, profile: &Profile) -> Option<RouterPlan> {
    use anvil_core::engines::start_guard::StartDecision;
    if profile.engine != EngineKind::LlamaCpp || profile.model.trim().is_empty() {
        return None;
    }
    let exe = llama_exe(state)?;
    let help = help_of(&exe).await;
    let settings = state.store.settings().ok()?;
    if router::own_server_reason(profile, false, settings.llamacpp_router, router::supports_router(help.as_ref())).is_some() {
        return None;
    }
    let files = crate::commands::library_files(state, &settings);
    let path = model_path(profile, &files)?;
    let (key, id) = key_and_id(profile, &path);
    router::entry_for(&as_routed(&state.store, profile, &path), &key, &id, &path, LlamaNames::from_help(help.as_ref()), help.as_ref()).ok()?;
    Some(match running_base(state).await {
        Some(base) => {
            let port = start_guard::port_of(&base).unwrap_or(9931);
            let steps = router::load_steps(None, &base, &id);
            RouterPlan { decision: StartDecision::Load { note: format!("Loads into the llama.cpp router on :{port} as \"{id}\"; every tool uses {base}/v1."), base_url: base, owner: Some(ROUTER_KEY.into()) }, steps }
        }
        None => {
            let rs = settings.llamacpp_router_options.clone();
            let preferred = rs.port.unwrap_or_else(|| start_guard::default_start_port(EngineKind::LlamaCpp));
            let port = router_port(state, &rs).unwrap_or(preferred);
            let moved = if port == preferred { String::new() } else { format!(" (:{preferred} is taken)") };
            let args = router::router_args(&preset_path(state).to_string_lossy(), port, help.as_ref(), &rs);
            let steps = router::load_steps(Some((&exe.to_string_lossy(), &args)), &start_guard::local_url(port), &id);
            RouterPlan { decision: StartDecision::Start { port, note: Some(format!("Starts the llama.cpp router on :{port}{moved} and loads \"{id}\" into it; every tool uses one URL.")) }, steps }
        }
    })
}

/// The router entry a profile editor shows for `profile`, when it would run in the router
/// (sync: the editor's live preview never waits), and the router's base URL as a start would
/// use it. `help` is the cached help of the installed build.
pub(crate) fn editor_entry(state: &AppState, profile: &Profile, help: Option<&HelpFlags>) -> Option<(RouterEntry, String)> {
    let settings = state.store.settings().ok()?;
    if router::own_server_reason(profile, false, settings.llamacpp_router, router::supports_router(help)).is_some() || profile.model.trim().is_empty() {
        return None;
    }
    let path = profile.model.clone();
    let (key, id) = key_and_id(profile, &path);
    // Only what the preset file can hold: env and raw flags are checked without a model path.
    let entry = router::entry_for(profile, &key, &id, if Path::new(&path).is_file() { &path } else { "model.gguf" }, LlamaNames::from_help(help), help).ok()?;
    let base = state.running.live_record(ROUTER_KEY).map(|r| r.base_url).unwrap_or_else(|| {
        start_guard::local_url(settings.llamacpp_router_options.port.unwrap_or_else(|| start_guard::default_start_port(EngineKind::LlamaCpp)))
    });
    Some((entry, base))
}

/// Unload `id` from the router at `base`.
pub(crate) async fn unload(state: &AppState, base: &str, id: &str) -> Result<()> {
    let r = req(state, reqwest::Method::POST, format!("{base}/models/unload"), base).json(&serde_json::json!({ "model": id })).send().await?;
    if r.status().is_success() {
        return Ok(());
    }
    let status = r.status().as_u16();
    let body = r.text().await.unwrap_or_default();
    // Already unloaded is what Stop wanted.
    if body.to_ascii_lowercase().contains("not running") || body.to_ascii_lowercase().contains("not loaded") {
        return Ok(());
    }
    Err(Error::Other(format!("the router answered {status}: {}", body.chars().take(200).collect::<String>())))
}

/// Wait until `id` has left the router's memory; false when it is still there after 20 seconds.
pub(crate) async fn wait_unloaded(state: &AppState, base: &str, id: &str) -> bool {
    for _ in 0..80 {
        if models(state, base, false).await.is_ok_and(|l| !l.iter().any(|m| m.id == id && m.state.in_memory())) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

/// Drop this session's unsaved entry of profile `name` (an unsaved start), so the saved profile,
/// or its removal, is what the router gets next.
pub(crate) fn forget_unsaved(name: &str) {
    let id = router::model_id(name);
    extras().lock().unwrap().retain(|k, e| !(k == &id && e.key == name));
}

/// After a saved profile changed: when the router runs, write the preset file again and have
/// it read it, so tools see the profile by name (a loaded model whose settings changed is
/// unloaded by the router and loads again with them on its next request).
pub(crate) async fn refresh(state: &State<'_, AppState>) {
    let Some(base) = running_base(state).await else { return };
    let Some(exe) = llama_exe(state) else { return };
    let help = help_of(&exe).await;
    let _ = write_presets(state, help.as_ref(), Some(&base)).await;
}

/// One model in the router panel.
#[derive(Serialize, Clone, Debug)]
pub struct RouterModelView {
    pub id: String,
    pub state: ModelState,
    /// The Anvil profile (or quick launch) it comes from; `None` for models the router found
    /// itself (llama.cpp's download cache).
    pub profile: Option<String>,
    pub context_length: Option<u64>,
    pub exit_code: Option<i32>,
}

/// The router panel on the Engines page.
#[derive(Serialize, Clone, Debug)]
pub struct RouterStatus {
    /// The installed llama.cpp has router mode.
    pub supported: bool,
    /// The Settings switch.
    pub enabled: bool,
    pub running: bool,
    /// `http://127.0.0.1:9931` while it runs.
    pub base_url: Option<String>,
    /// Its run key, for the console.
    pub key: String,
    pub models: Vec<RouterModelView>,
    /// Saved llama.cpp profiles that start on a server of their own, and why.
    pub skipped: Vec<Skipped>,
    pub preset_path: String,
    /// The installed llama.cpp build, when there is one.
    pub installed: bool,
}

fn views(entries: &[RouterEntry], listed: Option<Vec<RouterModel>>) -> Vec<RouterModelView> {
    let profile_of = |id: &str| entries.iter().find(|e| e.id == id).map(|e| e.key.clone());
    match listed {
        Some(list) => list
            .into_iter()
            .map(|m| RouterModelView { profile: profile_of(&m.id), id: m.id, state: m.state, context_length: m.context_length, exit_code: m.exit_code })
            .collect(),
        None => {
            let mut seen = std::collections::BTreeSet::new();
            entries
                .iter()
                .rev()
                .filter(|e| seen.insert(e.id.clone()))
                .map(|e| RouterModelView { id: e.id.clone(), state: ModelState::Unloaded, profile: Some(e.key.clone()), context_length: None, exit_code: None })
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect()
        }
    }
}

#[tauri::command]
pub async fn router_status(state: State<'_, AppState>) -> Result<RouterStatus> {
    let settings = state.store.settings()?;
    let exe = llama_exe(&state);
    let help = match &exe {
        Some(e) => help_of(e).await,
        None => None,
    };
    let supported = router::supports_router(help.as_ref());
    // Read only: the panel polls every 2 s, and the file is written by starts and saves.
    let (entries, skipped) = if supported {
        let (e, _, s) = presets(&state, help.as_ref()).await?;
        (e, s)
    } else {
        (vec![], vec![])
    };
    let base = running_base(&state).await;
    let listed = match &base {
        Some(b) => models(&state, b, false).await.ok(),
        None => None,
    };
    Ok(RouterStatus {
        supported,
        enabled: settings.llamacpp_router,
        running: base.is_some(),
        models: views(&entries, listed),
        base_url: base,
        key: ROUTER_KEY.into(),
        skipped,
        preset_path: preset_path(&state).to_string_lossy().to_string(),
        installed: exe.is_some(),
    })
}

#[tauri::command]
pub async fn router_start(app: AppHandle, state: State<'_, AppState>) -> Result<String> {
    ensure_router(&app, &state).await
}

/// Stop the router (every model in it ends with it) and the runs loaded into it.
pub(crate) fn stop_routed_runs(state: &AppState, base: &str) {
    for r in state.running.records().into_iter().filter(|r| r.is_live() && r.pid.is_none() && r.engine == EngineKind::LlamaCpp && anvil_core::engines::runstate::same_endpoint(&r.base_url, base)) {
        let _ = state.running.stop(&r.key);
    }
}

#[tauri::command]
pub async fn router_stop(app: AppHandle, state: State<'_, AppState>) -> Result<crate::commands::StopOutcome> {
    crate::commands::stop_run(&app, &state, ROUTER_KEY).await
}

/// Load a model the router lists (from the router panel). Profiles load through their own
/// start; this is for ids such as llama.cpp's cache models, and a profile's id.
#[tauri::command]
pub async fn router_load(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<String> {
    // A saved profile loads through its start, so it is a run Anvil can stop like any other.
    let saved = state.store.profiles().unwrap_or_default().into_iter().find(|p| p.engine == EngineKind::LlamaCpp && !p.own_server && router::model_id(&p.name) == id);
    if let Some(p) = saved {
        if let Routed::Started(s) = try_start(&app, &state, &p, false).await? {
            return Ok(s.note.unwrap_or_else(|| format!("Loading \"{id}\" in the llama.cpp router")));
        }
    }
    let base = ensure_router(&app, &state).await?;
    let r = req(&state, reqwest::Method::POST, format!("{base}/models/load"), &base).json(&serde_json::json!({ "model": id })).send().await?;
    let status = r.status().as_u16();
    let body = r.text().await.unwrap_or_default();
    match router::load_answer(status, &body) {
        LoadAnswer::Loading => Ok(format!("Loading \"{id}\" in the llama.cpp router")),
        LoadAnswer::AlreadyRunning => Ok(format!("\"{id}\" is already loaded")),
        LoadAnswer::NotFound => Err(Error::Other(format!("the router has no model \"{id}\""))),
        LoadAnswer::Failed(e) => Err(Error::Other(e)),
    }
}

/// Unload a model from the router (from the router panel), and end the Anvil run for it.
#[tauri::command]
pub async fn router_unload(state: State<'_, AppState>, id: String) -> Result<String> {
    let base = running_base(&state).await.ok_or_else(|| Error::Other("the llama.cpp router is not running".into()))?;
    unload(&state, &base, &id).await?;
    for r in state.running.records().into_iter().filter(|r| r.is_live() && r.pid.is_none() && r.engine == EngineKind::LlamaCpp && r.loaded.iter().any(|l| l == &id)) {
        let _ = state.running.stop(&r.key);
    }
    Ok(format!("Unloaded \"{id}\" from the llama.cpp router; the router keeps running"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, key: &str) -> RouterEntry {
        RouterEntry { id: id.into(), key: key.into(), options: vec![] }
    }

    #[test]
    fn panel_lists_presets_when_the_router_is_off() {
        let v = views(&[entry("a", "A"), entry("b", "B"), entry("a", "A2")], None);
        let ids: Vec<(&str, Option<&str>)> = v.iter().map(|m| (m.id.as_str(), m.profile.as_deref())).collect();
        assert_eq!(ids, vec![("b", Some("B")), ("a", Some("A2"))]);
        assert!(v.iter().all(|m| m.state == ModelState::Unloaded));
    }

    #[test]
    fn panel_names_the_profile_of_each_listed_model() {
        let listed = vec![
            RouterModel { id: "a".into(), state: ModelState::Loaded, exit_code: None, context_length: Some(4096), source: Some("preset".into()) },
            RouterModel { id: "org/cached:Q4_K_M".into(), state: ModelState::Unloaded, exit_code: None, context_length: None, source: Some("cache".into()) },
        ];
        let v = views(&[entry("a", "A")], Some(listed));
        assert_eq!(v[0].profile.as_deref(), Some("A"));
        assert_eq!(v[1].profile, None);
    }
}
