//! What each engine is doing right now, said precisely: is its app window open, is only its
//! background service up, is its server on with no model, or is a model loaded (which one).
//!
//! A port answering is not the same as "running a model". LM Studio keeps its server up after
//! the window closes (the app stays in the tray, or the headless `llmster` daemon serves on its
//! own), and Ollama's service answers with nothing in memory. This module merges the detected
//! servers (`EngineStatus`) with a process snapshot into one `EnginePresence` per engine.
//!
//! Pure logic; the process snapshot (`snapshot_processes`) is the only system call.

use serde::{Deserialize, Serialize};

use super::{EngineKind, EngineStatus};

/// One process, as far as presence cares.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct ProcessInfo {
    pub pid: u32,
    /// File name, e.g. `LM Studio.exe`.
    pub name: String,
    /// Full path of the executable when known.
    pub exe: Option<String>,
    /// Owns a visible top-level window. `None` where Anvil cannot tell (macOS, Linux).
    pub has_window: Option<bool>,
}

/// The engine's desktop app or background service.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AppState {
    /// The app's window is open.
    WindowOpen,
    /// The app runs with no window (closed to the tray, or minimised to the background).
    Background,
    /// Only a headless service runs (LM Studio's `llmster` daemon, `ollama serve`).
    Headless,
    /// The app runs; whether a window is open is unknown on this OS.
    Running,
    /// No process of this engine was found.
    NotRunning,
    /// The engine has no app or service process Anvil knows how to recognise.
    Unknown,
}

/// The engine's HTTP server.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ServerState {
    /// Nothing answers.
    Off,
    /// The server answers but refused the request: it needs an API key.
    Locked,
    /// The server answers and has no chat model in memory.
    NoModel,
    /// At least one chat model is loaded.
    ModelLoaded,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LoadedModel {
    pub id: String,
    pub context_length: Option<u64>,
}

/// Overall tone for badges: `ok` (model loaded), `idle` (server up, no model), `warn` (needs a
/// key), `off` (app only, or nothing).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PresenceTone {
    Ok,
    Idle,
    Warn,
    Off,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EnginePresence {
    pub kind: EngineKind,
    /// The server's address, when one answers.
    pub base_url: Option<String>,
    pub app: AppState,
    pub server: ServerState,
    /// Chat models in memory (embedding models are left out).
    pub loaded: Vec<LoadedModel>,
    /// Models the server lists but has not loaded (LM Studio and Ollama list everything on disk).
    pub available: usize,
    pub version: Option<String>,
    /// A short label for a badge: "Model loaded", "Server on, no model", "App open, server off".
    pub label: String,
    /// One sentence that says exactly what is up, naming the model when one is loaded.
    pub detail: String,
    pub tone: PresenceTone,
}

impl EnginePresence {
    /// A chat model is loaded and the server answers.
    pub fn has_model(&self) -> bool {
        self.server == ServerState::ModelLoaded
    }
}

/// How to recognise an engine's processes. Names are matched case-insensitively against the
/// file name without `.exe`; `path_needles` against the full path (for apps whose executable
/// has a generic name).
struct ProcMatch {
    /// The desktop app (has a window when open).
    app: &'static [&'static str],
    /// A service that runs without a window.
    service: &'static [&'static str],
    path_needles: &'static [&'static str],
}

fn proc_match(kind: EngineKind) -> Option<ProcMatch> {
    use EngineKind::*;
    Some(match kind {
        // LM Studio is also distributed as "Bionic" on some machines; `llmster` is its headless
        // daemon, which keeps serving after the window closes.
        LmStudio => ProcMatch { app: &["lm studio", "lmstudio", "bionic"], service: &["llmster"], path_needles: &[] },
        Ollama => ProcMatch { app: &["ollama app"], service: &["ollama"], path_needles: &[] },
        Jan => ProcMatch { app: &["jan"], service: &[], path_needles: &[] },
        Gpt4All => ProcMatch { app: &["gpt4all"], service: &[], path_needles: &["gpt4all"] },
        Msty => ProcMatch { app: &["msty", "msty studio"], service: &["msty-local", "msty-local-ai"], path_needles: &[] },
        Lemonade => ProcMatch { app: &["lemonade-tray"], service: &["lemonade-server", "lemonade-router", "lemonade"], path_needles: &[] },
        KoboldCpp => ProcMatch { app: &[], service: &["koboldcpp", "koboldcpp_cu12", "koboldcpp_nocuda", "koboldcpp_rocm"], path_needles: &[] },
        LlamaCpp => ProcMatch { app: &[], service: &["llama-server"], path_needles: &[] },
        Magnitude => ProcMatch { app: &["magnitude"], service: &["magnitude-service"], path_needles: &[] },
        LlamaSwap => ProcMatch { app: &[], service: &["llama-swap"], path_needles: &[] },
        Strata => ProcMatch { app: &[], service: &["strata"], path_needles: &[] },
        Llamafile => ProcMatch { app: &[], service: &["llamafile"], path_needles: &[] },
        // `mlx_lm.server` is a Python script: the process is the Python of its environment
        // (uv tool, pipx venv or Homebrew's libexec), so it is matched by that path.
        MlxLm => ProcMatch { app: &[], service: &["mlx_lm.server"], path_needles: &["/uv/tools/mlx-lm/", "/pipx/venvs/mlx-lm/", "/cellar/mlx-lm/"] },
        _ => return None,
    })
}

fn stem(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").map(str::to_string).unwrap_or(lower)
}

/// A process belongs to another engine's private folder (LM Studio runs its own
/// `llama-server.exe` under `.lmstudio`), so it must not count as that other engine.
fn owned_by_other(kind: EngineKind, p: &ProcessInfo) -> bool {
    let path = p.exe.as_deref().unwrap_or("").to_ascii_lowercase().replace('\\', "/");
    match kind {
        EngineKind::LlamaCpp => path.contains("/.lmstudio/") || path.contains("/lm studio/") || path.contains("/ollama/") || path.contains("/jan/"),
        _ => false,
    }
}

/// The state of an engine's app or service from a process snapshot.
pub fn app_state(kind: EngineKind, procs: &[ProcessInfo]) -> AppState {
    let Some(m) = proc_match(kind) else { return AppState::Unknown };
    let mut app_procs = Vec::new();
    let mut service = false;
    for p in procs {
        if owned_by_other(kind, p) {
            continue;
        }
        let s = stem(&p.name);
        let path = p.exe.as_deref().unwrap_or("").to_ascii_lowercase();
        let by_path = m.path_needles.iter().any(|n| path.replace('\\', "/").contains(n));
        if m.app.contains(&s.as_str()) || (by_path && !m.app.is_empty()) {
            app_procs.push(p);
        } else if m.service.contains(&s.as_str()) || by_path {
            service = true;
        }
    }
    if !app_procs.is_empty() {
        if app_procs.iter().any(|p| p.has_window == Some(true)) {
            return AppState::WindowOpen;
        }
        if app_procs.iter().all(|p| p.has_window == Some(false)) {
            return AppState::Background;
        }
        return AppState::Running;
    }
    if service {
        return AppState::Headless;
    }
    if m.app.is_empty() && m.service.is_empty() {
        AppState::Unknown
    } else {
        AppState::NotRunning
    }
}

fn server_state(s: Option<&EngineStatus>) -> ServerState {
    match s {
        None => ServerState::Off,
        Some(s) if !s.running => ServerState::Off,
        Some(s) if s.models.iter().any(|m| m.loaded && !m.embedding) => ServerState::ModelLoaded,
        Some(s) if needs_key(s) => ServerState::Locked,
        Some(_) => ServerState::NoModel,
    }
}

/// The detection note says the server refused the request for want of a key.
pub fn needs_key(s: &EngineStatus) -> bool {
    s.models.is_empty() && s.note.as_deref().map(|n| {
        let n = n.to_ascii_lowercase();
        n.contains("key") || n.contains("token") || n.contains("401") || n.contains("auth")
    }).unwrap_or(false)
}

fn app_phrase(kind: EngineKind, app: AppState) -> Option<String> {
    let name = kind.display_name();
    Some(match app {
        AppState::WindowOpen => format!("The {name} window is open."),
        AppState::Background => format!("The {name} window is closed, but the app keeps running in the background (tray)."),
        AppState::Headless => match kind {
            EngineKind::LmStudio => "Only LM Studio's headless service (llmster) is running; no window is open.".into(),
            _ => format!("{name} runs as a background service with no window."),
        },
        AppState::Running => format!("The {name} app is running."),
        AppState::NotRunning | AppState::Unknown => return None,
    })
}

/// A loaded model's id as people read it: an id that is a quick launch's internal run name
/// (LM Studio lists a model loaded with `--identifier lmstudio-quick` under that name) is
/// described instead of shown as if it were a model.
pub fn display_model_id(id: &str) -> String {
    if crate::profiles::is_quick_launch(id) {
        "a model from a quick launch (default settings)".into()
    } else {
        id.to_string()
    }
}

fn model_list(loaded: &[LoadedModel]) -> String {
    let n = |i: usize| display_model_id(&loaded[i].id);
    match loaded.len() {
        0 => String::new(),
        1 => n(0),
        2 => format!("{} and {}", n(0), n(1)),
        k => format!("{}, {} and {} more", n(0), n(1), k - 2),
    }
}

/// One engine's presence from its detected server (if any) and the process snapshot.
pub fn presence(kind: EngineKind, status: Option<&EngineStatus>, procs: &[ProcessInfo]) -> EnginePresence {
    let app = app_state(kind, procs);
    let server = server_state(status);
    let loaded: Vec<LoadedModel> = status
        .map(|s| s.models.iter().filter(|m| m.loaded && !m.embedding).map(|m| LoadedModel { id: m.id.clone(), context_length: m.context_length }).collect())
        .unwrap_or_default();
    let available = status.map(|s| s.models.iter().filter(|m| !m.loaded && !m.embedding).count()).unwrap_or(0);
    let name = kind.display_name();
    let url = status.filter(|s| s.running).map(|s| s.base_url.clone());
    let at = url.as_deref().map(|u| format!(" at {u}")).unwrap_or_default();
    let (label, server_text, tone) = match server {
        ServerState::ModelLoaded => (
            if loaded.len() == 1 { "Model loaded".to_string() } else { format!("{} models loaded", loaded.len()) },
            format!("{name} is serving {}{at}.", model_list(&loaded)),
            PresenceTone::Ok,
        ),
        ServerState::NoModel => (
            if available > 0 && kind == EngineKind::Magnitude { "Server on".to_string() } else { "Server on, no model".to_string() },
            if available > 0 && kind == EngineKind::Magnitude {
                format!("The {name} server answers{at} with {available} model{} ready; each loads on its first request.", if available == 1 { "" } else { "s" })
            } else if available > 0 {
                format!("The {name} server answers{at} but no model is loaded ({available} on disk). Load one before chatting or benchmarking.")
            } else {
                format!("The {name} server answers{at} but no model is loaded.")
            },
            PresenceTone::Idle,
        ),
        ServerState::Locked => (
            "Needs an API key".to_string(),
            format!("The {name} server answers{at} but asks for an API key. Add it on the engine card."),
            PresenceTone::Warn,
        ),
        ServerState::Off => (
            match app {
                AppState::WindowOpen => "App open, server off",
                AppState::Background => "In background, server off",
                AppState::Headless | AppState::Running => "Running, server off",
                AppState::NotRunning | AppState::Unknown => "Not running",
            }
            .to_string(),
            match app {
                AppState::NotRunning | AppState::Unknown => format!("{name} is not running."),
                _ => format!("No {name} server answers on the ports Anvil checks."),
            },
            PresenceTone::Off,
        ),
    };
    let detail = match app_phrase(kind, app) {
        Some(a) if server != ServerState::Off || !matches!(app, AppState::NotRunning | AppState::Unknown) => format!("{a} {server_text}"),
        _ => server_text,
    };
    EnginePresence {
        kind,
        base_url: url,
        app,
        server,
        loaded,
        available,
        version: status.and_then(|s| s.version.clone()),
        label,
        detail,
        tone,
    }
}

/// Presence for every detected server, plus every engine whose app or service runs with no
/// server answering. Servers come first, in detection order.
pub fn presence_all(detected: &[EngineStatus], procs: &[ProcessInfo]) -> Vec<EnginePresence> {
    let mut out: Vec<EnginePresence> = detected.iter().filter(|d| d.running).map(|d| presence(d.kind, Some(d), procs)).collect();
    for kind in EngineKind::ALL {
        if out.iter().any(|p| p.kind == kind) {
            continue;
        }
        let p = presence(kind, None, procs);
        if !matches!(p.app, AppState::NotRunning | AppState::Unknown) {
            out.push(p);
        }
    }
    out
}

/// One line for the status bar: the loaded models first, then idle servers, then apps.
pub fn summary_line(all: &[EnginePresence]) -> String {
    let loaded: Vec<&EnginePresence> = all.iter().filter(|p| p.has_model()).collect();
    let idle = all.iter().filter(|p| matches!(p.server, ServerState::NoModel | ServerState::Locked)).count();
    let apps = all.iter().filter(|p| p.server == ServerState::Off).count();
    let mut parts = Vec::new();
    match loaded.len() {
        0 => {}
        1 => parts.push(format!("{}: {}", loaded[0].kind.display_name(), model_list(&loaded[0].loaded))),
        n => parts.push(format!("{n} engines with a model loaded")),
    }
    if idle > 0 {
        parts.push(if idle == 1 && loaded.is_empty() {
            let p = all.iter().find(|p| matches!(p.server, ServerState::NoModel | ServerState::Locked)).unwrap();
            format!("{} server on, no model", p.kind.display_name())
        } else {
            format!("{idle} idle server{}", if idle == 1 { "" } else { "s" })
        });
    }
    if apps > 0 && loaded.is_empty() && idle == 0 {
        let p = all.iter().find(|p| p.server == ServerState::Off).unwrap();
        parts.push(format!("{}: {}", p.kind.display_name(), p.label.to_ascii_lowercase()));
    }
    if parts.is_empty() { "No engine running".into() } else { parts.join(" · ") }
}

/// Take a process snapshot, with window visibility on Windows.
pub fn snapshot_processes() -> Vec<ProcessInfo> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let Ok(mut sys) = System::new() else { return Vec::new() };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    let windows = windowed_pids();
    sys.processes()
        .values()
        .map(|p| {
            let pid = p.pid().as_u32();
            ProcessInfo {
                pid,
                name: p.name().to_string_lossy().to_string(),
                exe: p.exe().map(|e| e.display().to_string()),
                has_window: windows.as_ref().map(|w| w.contains(&pid)),
            }
        })
        .collect()
}

/// Process ids that own a visible, titled, unowned top-level window. `None` off Windows.
#[cfg(windows)]
fn windowed_pids() -> Option<std::collections::HashSet<u32>> {
    use std::collections::HashSet;
    type Hwnd = *mut core::ffi::c_void;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumWindows(cb: unsafe extern "system" fn(Hwnd, isize) -> i32, lparam: isize) -> i32;
        fn IsWindowVisible(hwnd: Hwnd) -> i32;
        fn GetWindowTextLengthW(hwnd: Hwnd) -> i32;
        fn GetWindow(hwnd: Hwnd, cmd: u32) -> Hwnd;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
    }
    const GW_OWNER: u32 = 4;
    unsafe extern "system" fn cb(hwnd: Hwnd, lparam: isize) -> i32 {
        // SAFETY: `lparam` is the `HashSet` passed to `EnumWindows` below, alive for the call.
        unsafe {
            let set = &mut *(lparam as *mut HashSet<u32>);
            if IsWindowVisible(hwnd) != 0 && GetWindowTextLengthW(hwnd) > 0 && GetWindow(hwnd, GW_OWNER).is_null() {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, &mut pid);
                set.insert(pid);
            }
        }
        1
    }
    let mut set: HashSet<u32> = HashSet::new();
    unsafe {
        EnumWindows(cb, &mut set as *mut HashSet<u32> as isize);
    }
    Some(set)
}

#[cfg(not(windows))]
fn windowed_pids() -> Option<std::collections::HashSet<u32>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineModel;

    fn proc(pid: u32, name: &str, exe: &str, win: Option<bool>) -> ProcessInfo {
        ProcessInfo { pid, name: name.into(), exe: Some(exe.into()), has_window: win }
    }

    fn lms(models: Vec<EngineModel>) -> EngineStatus {
        EngineStatus { kind: EngineKind::LmStudio, base_url: "http://127.0.0.1:1234".into(), running: true, version: None, models, note: None }
    }

    fn m(id: &str, loaded: bool) -> EngineModel {
        EngineModel { id: id.into(), loaded, context_length: Some(32768), ..Default::default() }
    }

    #[test]
    fn window_open_versus_tray_versus_headless() {
        let open = vec![proc(1, "LM Studio.exe", "C:/LM Studio/LM Studio.exe", Some(true)), proc(2, "LM Studio.exe", "C:/LM Studio/LM Studio.exe", Some(false))];
        assert_eq!(app_state(EngineKind::LmStudio, &open), AppState::WindowOpen);
        let tray = vec![proc(1, "Bionic.exe", "C:/Bionic/Bionic.exe", Some(false))];
        assert_eq!(app_state(EngineKind::LmStudio, &tray), AppState::Background);
        let daemon = vec![proc(5, "llmster.exe", "C:/Users/me/.lmstudio/llmster/llmster.exe", Some(false))];
        assert_eq!(app_state(EngineKind::LmStudio, &daemon), AppState::Headless);
        assert_eq!(app_state(EngineKind::LmStudio, &[]), AppState::NotRunning);
        let mac = vec![proc(1, "LM Studio", "/Applications/LM Studio.app/Contents/MacOS/LM Studio", None)];
        assert_eq!(app_state(EngineKind::LmStudio, &mac), AppState::Running);
        assert_eq!(app_state(EngineKind::Vllm, &[]), AppState::Unknown);
        // MLX-LM has no app: the Python of its uv environment counts as its service.
        let mlx = [ProcessInfo { pid: 9, name: "python3.12".into(), exe: Some("/Users/me/.local/share/uv/tools/mlx-lm/bin/python3.12".into()), has_window: None }];
        assert_eq!(app_state(EngineKind::MlxLm, &mlx), AppState::Headless);
        let other_python = [ProcessInfo { pid: 9, name: "python3.12".into(), exe: Some("/opt/homebrew/bin/python3.12".into()), has_window: None }];
        assert_eq!(app_state(EngineKind::MlxLm, &other_python), AppState::NotRunning);
    }

    #[test]
    fn lm_studio_llama_server_is_not_llama_cpp() {
        let p = vec![proc(9, "llama-server.exe", "C:\\Users\\me\\.lmstudio\\extensions\\backends\\llama.cpp-win\\llama-server.exe", Some(false))];
        assert_eq!(app_state(EngineKind::LlamaCpp, &p), AppState::NotRunning);
        let own = vec![proc(9, "llama-server.exe", "C:/Users/me/Anvil/engines/llamacpp/b9000/llama-server.exe", Some(false))];
        assert_eq!(app_state(EngineKind::LlamaCpp, &own), AppState::Headless);
    }

    #[test]
    fn magnitude_with_models_on_disk_is_ready_not_empty() {
        let s = EngineStatus {
            kind: EngineKind::Magnitude,
            base_url: "http://127.0.0.1:10100/inference".into(),
            running: true,
            version: Some("0.3.48".into()),
            models: vec![crate::engines::EngineModel { id: "local:qwen".into(), ..Default::default() }],
            note: None,
        };
        let p = presence(EngineKind::Magnitude, Some(&s), &[]);
        assert_eq!(p.label, "Server on");
        assert!(p.detail.contains("1 model ready; each loads on its first request"), "{}", p.detail);
    }

    #[test]
    fn closed_window_with_server_and_no_model_is_not_called_running_a_model() {
        // The owner's case: window closed, server still up through the background app, nothing loaded.
        let procs = vec![proc(1, "LM Studio.exe", "x", Some(false))];
        let p = presence(EngineKind::LmStudio, Some(&lms(vec![m("qwen", false), m("gemma", false)])), &procs);
        assert_eq!(p.server, ServerState::NoModel);
        assert_eq!(p.app, AppState::Background);
        assert_eq!(p.label, "Server on, no model");
        assert!(!p.has_model());
        assert_eq!(p.available, 2);
        assert!(p.detail.contains("window is closed"), "{}", p.detail);
        assert!(p.detail.contains("no model is loaded (2 on disk)"), "{}", p.detail);
        assert_eq!(p.tone, PresenceTone::Idle);
    }

    #[test]
    fn loaded_model_is_named() {
        let procs = vec![proc(1, "LM Studio.exe", "x", Some(true))];
        let p = presence(EngineKind::LmStudio, Some(&lms(vec![m("qwen3.6-35b-a3b", true), m("gemma", false)])), &procs);
        assert_eq!(p.server, ServerState::ModelLoaded);
        assert_eq!(p.label, "Model loaded");
        assert_eq!(p.loaded, vec![LoadedModel { id: "qwen3.6-35b-a3b".into(), context_length: Some(32768) }]);
        assert!(p.detail.starts_with("The LM Studio window is open. LM Studio is serving qwen3.6-35b-a3b at http://127.0.0.1:1234."), "{}", p.detail);
    }

    #[test]
    fn embedding_models_do_not_count_as_loaded_chat_models() {
        let mut e = m("nomic-embed", true);
        e.embedding = true;
        let p = presence(EngineKind::LmStudio, Some(&lms(vec![e])), &[]);
        assert_eq!(p.server, ServerState::NoModel);
    }

    #[test]
    fn app_open_with_server_off() {
        let procs = vec![proc(1, "LM Studio.exe", "x", Some(true))];
        let p = presence(EngineKind::LmStudio, None, &procs);
        assert_eq!((p.server, p.label.as_str(), p.tone), (ServerState::Off, "App open, server off", PresenceTone::Off));
        assert_eq!(p.base_url, None);
    }

    #[test]
    fn a_locked_server_asks_for_a_key() {
        let mut s = lms(vec![]);
        s.note = Some("The server needs an API key (401)".into());
        let p = presence(EngineKind::LmStudio, Some(&s), &[]);
        assert_eq!((p.server, p.tone), (ServerState::Locked, PresenceTone::Warn));
    }

    #[test]
    fn all_and_summary() {
        let procs = vec![proc(1, "ollama app.exe", "x", Some(false)), proc(2, "LM Studio.exe", "x", Some(false))];
        let all = presence_all(&[lms(vec![m("qwen", false)])], &procs);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].kind, EngineKind::LmStudio);
        assert_eq!((all[1].kind, all[1].label.as_str()), (EngineKind::Ollama, "In background, server off"));
        assert_eq!(summary_line(&all), "LM Studio server on, no model");
        let all = presence_all(&[lms(vec![m("qwen", true)])], &[]);
        assert_eq!(summary_line(&all), "LM Studio: qwen");
        assert_eq!(summary_line(&[]), "No engine running");
        let only_app = presence_all(&[], &[proc(2, "LM Studio.exe", "x", Some(true))]);
        assert_eq!(summary_line(&only_app), "LM Studio: app open, server off");
    }

    /// Prints what this machine reports right now: `cargo test -p anvil-core live_presence -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_presence() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let detected = rt.block_on(crate::engines::detect::detect_local(crate::engines::detect::DEFAULT_PORTS, None));
        for p in presence_all(&detected, &snapshot_processes()) {
            println!("{:?} app={:?} server={:?} label={} | {}", p.kind, p.app, p.server, p.label, p.detail);
        }
    }

    #[test]
    fn quick_launch_run_names_are_not_shown_as_models() {
        assert_eq!(display_model_id("qwen3-4b"), "qwen3-4b");
        assert_eq!(display_model_id("lmstudio-quick"), "a model from a quick launch (default settings)");
        let loaded = vec![LoadedModel { id: "lmstudio-quick".into(), context_length: None }];
        assert!(!model_list(&loaded).contains("lmstudio-quick"));
    }
}
