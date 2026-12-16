//! Engine status: what Anvil started (and what became of it) merged with what answers on the
//! local ports.
//!
//! - `running`: a process Anvil started is alive and its own server answers with the model it
//!   was started with (`start_guard::record_served`). Another server answering on the same port
//!   does not count: that is how a failed start used to read as ready.
//! - `starting`: alive, but its server does not answer yet (loading a model), or the port is
//!   answered by somebody else's server.
//! - `external`: a server answers that Anvil did not start (never stopped or restarted by Anvil).
//! - `stopped`: stopped by the user, or exited cleanly.
//! - `crashed`: exited on its own with an error; the last log lines say why.

use serde::{Deserialize, Serialize};

use super::{EngineKind, EngineStatus};
use crate::profiles::Profile;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    Starting,
    Running,
    External,
    Stopped,
    Crashed,
}

/// What Anvil knows about one engine it started.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ManagedRecord {
    /// Profile name, or `<engine>-quick` for a quick launch.
    pub key: String,
    pub engine: EngineKind,
    pub base_url: String,
    /// `None` for engines Anvil asks to start a server it does not own (LM Studio's `lms`).
    pub pid: Option<u32>,
    pub command: Vec<String>,
    pub started_at: String,
    /// The process is still alive (always false when `pid` is `None`).
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub stopped_by_user: bool,
    /// What it was started with, so it can be restarted.
    pub profile: Option<Profile>,
    /// LM Studio: the identifiers of the models Anvil loaded for this run, so Stop unloads them.
    #[serde(default)]
    pub loaded: Vec<String>,
    /// LM Studio: Anvil started its server (it was not running), so Stop stops it again.
    #[serde(default)]
    pub server_started: bool,
}

impl ManagedRecord {
    /// Anvil still holds this run: its process is alive, or (LM Studio, no process of Anvil's)
    /// it was not stopped.
    pub fn is_live(&self) -> bool {
        // A run with no process ends when it is stopped, or (a model in the llama.cpp router)
        // when the router it was in exits (`exit_code` set then).
        self.alive || (self.pid.is_none() && !self.stopped_by_user && self.exit_code.is_none())
    }

    /// A profile loaded into the llama.cpp router (no process of its own; `loaded` holds its id).
    pub fn is_routed(&self) -> bool {
        self.pid.is_none() && self.engine == EngineKind::LlamaCpp && !self.loaded.is_empty() && self.key != super::router::ROUTER_KEY
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EngineRun {
    pub key: String,
    pub engine: EngineKind,
    pub base_url: String,
    pub state: RunState,
    pub pid: Option<u32>,
    pub exit_code: Option<i32>,
    pub started_at: Option<String>,
    pub command: Vec<String>,
    /// The last lines of its console (empty for external engines).
    pub last_lines: Vec<String>,
    /// Chat models the server reports as loaded.
    pub loaded_models: Vec<String>,
    pub version: Option<String>,
    /// Anvil can restart it (it started it and knows the profile).
    pub can_restart: bool,
    /// A short explanation: why it crashed, or that it is starting.
    pub note: Option<String>,
    /// Context of the loaded model, as the server reports it.
    #[serde(default)]
    pub context: Option<u64>,
    /// Parallel slots from the profile Anvil started it with.
    #[serde(default)]
    pub slots: Option<u32>,
}

/// `http://localhost:8080/` and `http://127.0.0.1:8080` are the same server.
pub fn same_endpoint(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches('/').trim_end_matches("/v1").replace("://localhost", "://127.0.0.1").to_ascii_lowercase();
    norm(a) == norm(b)
}

/// The state of one managed engine, given the server that answers at its address, if any. A
/// process of Anvil's is running only once that server is its own engine and reports the model
/// it was started with; anything else answering there leaves it starting (and a dead process
/// crashed or stopped, whoever answers).
pub fn classify(r: &ManagedRecord, server: Option<&EngineStatus>) -> RunState {
    let served = server.is_some_and(|s| super::start_guard::record_served(r, s));
    if r.pid.is_none() {
        if r.is_routed() {
            return routed_state(r, server);
        }
        return match (served, r.stopped_by_user) {
            (_, true) => RunState::Stopped,
            (true, false) => RunState::Running,
            (false, false) => RunState::Stopped,
        };
    }
    if r.alive {
        return if served { RunState::Running } else { RunState::Starting };
    }
    if r.stopped_by_user || r.exit_code == Some(0) {
        RunState::Stopped
    } else {
        RunState::Crashed
    }
}

/// The router's own entry for a routed run's model (ids compare exactly: the router does).
fn routed_model<'a>(r: &ManagedRecord, server: Option<&'a EngineStatus>) -> Option<&'a super::EngineModel> {
    server.filter(|s| s.running)?.models.iter().find(|m| r.loaded.contains(&m.id))
}

/// A profile in the llama.cpp router: Running once the router reports it loaded, Starting while
/// it loads, Crashed when its child failed (or the router exited under it), Stopped when the
/// router unloaded it (idle, LRU, memory margin, a preset reload) or no longer lists it.
fn routed_state(r: &ManagedRecord, server: Option<&EngineStatus>) -> RunState {
    if r.stopped_by_user {
        return RunState::Stopped;
    }
    if let Some(code) = r.exit_code {
        return if code == 0 { RunState::Stopped } else { RunState::Crashed };
    }
    let Some(s) = server.filter(|s| s.running) else { return RunState::Stopped };
    match routed_model(r, Some(s)) {
        Some(m) if m.status.as_deref() == Some("failed") => RunState::Crashed,
        Some(m) if m.loaded => RunState::Running,
        Some(m) if matches!(m.status.as_deref(), Some("unloaded")) => RunState::Stopped,
        Some(_) => RunState::Starting,
        // The router answers without listing it: the router of another session, or a preset
        // reload removed it. A router that lists nothing yet (still reading its presets) waits.
        None if s.models.is_empty() => RunState::Starting,
        None => RunState::Stopped,
    }
}

/// Why a routed run is not running, for its row (`None` when it runs or loads).
fn routed_note(r: &ManagedRecord, server: Option<&EngineStatus>, state: RunState, port: &str) -> Option<String> {
    let id = r.loaded.join(", ");
    match state {
        RunState::Crashed if r.exit_code.is_some() => Some(format!("The llama.cpp router on {port} exited (code {}), and \"{id}\" with it.", r.exit_code.unwrap_or(-1))),
        RunState::Crashed => {
            let code = routed_model(r, server).and_then(|m| m.exit_code).map(|c| format!(" (exit code {c})")).unwrap_or_default();
            Some(format!("\"{id}\" failed to load in the llama.cpp router{code}; the router's console has the reason."))
        }
        RunState::Stopped if r.stopped_by_user => None,
        RunState::Stopped if r.exit_code.is_some() => Some(format!("The llama.cpp router on {port} stopped, and \"{id}\" with it.")),
        RunState::Stopped => Some(match routed_model(r, server) {
            Some(_) => format!("\"{id}\" was unloaded by the llama.cpp router (idle, least recently used, or to free memory); it loads again on the next request."),
            None if server.is_some_and(|s| s.running) => format!("The llama.cpp router on {port} no longer lists \"{id}\"."),
            None => format!("The llama.cpp router on {port} is not answering."),
        }),
        RunState::Starting => Some(format!("Loading \"{id}\" in the llama.cpp router on {port}.")),
        _ => None,
    }
}

/// A one-line reason for a crash from the console's last lines, when it is a common one.
pub fn crash_hint(lines: &[String]) -> Option<String> {
    let text = lines.join("\n").to_ascii_lowercase();
    let hints: [(&[&str], &str); 6] = [
        (&["out of memory", "cudamalloc failed", "failed to allocate", "erroroutofdevicememory"], "Out of GPU memory: lower the context, the KV cache type or the GPU layers."),
        (&["address already in use", "couldn't bind", "could not bind", "only one usage of each socket address"], "The port is already in use: stop the other server or pick another port."),
        (&["failed to load model", "error loading model", "unable to load model"], "The model could not be loaded: check the file and that this build supports its architecture."),
        (&["unknown model architecture"], "This build does not know the model's architecture: update the engine."),
        (&["no such file", "cannot find the file", "file not found"], "A file was not found: check the model path in the profile."),
        (&["invalid argument", "unknown argument", "error: invalid"], "The engine rejected an argument: check the profile's extra options."),
    ];
    hints.iter().find(|(needles, _)| needles.iter().any(|n| text.contains(n))).map(|(_, h)| h.to_string())
}

/// Merge Anvil's records with the detected servers. Records come first (newest start first),
/// then external servers in the order detected. `logs(key)` returns a record's console lines;
/// the last `tail` of them are kept.
pub fn merge(records: &[ManagedRecord], detected: &[EngineStatus], logs: impl Fn(&str) -> Vec<String>, tail: usize) -> Vec<EngineRun> {
    let mut sorted: Vec<&ManagedRecord> = records.iter().collect();
    sorted.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    let mut claimed = vec![false; detected.len()];
    let mut out = Vec::new();
    for r in sorted {
        let hit = detected.iter().position(|d| d.running && same_endpoint(&d.base_url, &r.base_url));
        let server = hit.map(|i| &detected[i]);
        let state = classify(r, server);
        // Only its own server is claimed; somebody else's on the same port stays listed as external.
        let own = state == RunState::Running;
        if own {
            if let Some(i) = hit {
                claimed[i] = true;
            }
        }
        let lines = logs(&r.key);
        let last_lines: Vec<String> = lines[lines.len().saturating_sub(tail)..].to_vec();
        let port = super::start_guard::port_of(&r.base_url).map(|p| format!(":{p}")).unwrap_or_else(|| r.base_url.clone());
        let other = server.filter(|_| !own).map(|s| format!("another {} server", s.kind.display_name()));
        let note = match state {
            RunState::Crashed => {
                let why = crash_hint(&last_lines).unwrap_or_else(|| match r.exit_code {
                    Some(c) => format!("Exited with code {c}."),
                    None => "Exited unexpectedly.".into(),
                });
                Some(match &other {
                    Some(o) => format!("{why} {port} is answered by {o}, which does not run these settings."),
                    None => why,
                })
            }
            RunState::Starting => Some(match &other {
                Some(o) => format!("Started, but {port} is answered by {o} for now; waiting for this run's own server and model."),
                None => "Started; the server is not answering yet (loading the model).".into(),
            }),
            RunState::Stopped if r.pid.is_some() && !r.stopped_by_user => Some(match &other {
                Some(o) => format!("Exited. {port} is answered by {o}."),
                None => "Exited.".into(),
            }),
            _ => None,
        };
        let d = server.filter(|_| own);
        // In the llama.cpp router a profile's run is one of its models, and the router's own run
        // holds them all: each row says which it is and shows only what is its own.
        let routed = r.is_routed();
        let router = r.key == super::router::ROUTER_KEY;
        let note = if routed && state != RunState::Running { routed_note(r, server, state, &port) } else { note };
        let mut models = d.map(loaded).unwrap_or_default();
        let mut context = d.and_then(loaded_context);
        let mut note = note;
        if routed {
            models.retain(|m| r.loaded.contains(m));
            context = d.and_then(|d| d.models.iter().find(|m| m.loaded && r.loaded.contains(&m.id)).and_then(|m| m.context_length));
            if note.is_none() {
                note = Some(format!("Model \"{}\" in the llama.cpp router on {port}", r.loaded.join(", ")));
            }
        } else if router {
            // One context for several models would be one model's; show it only when it is the only one.
            if models.len() != 1 {
                context = None;
            }
            if note.is_none() {
                note = Some("llama.cpp router: every tool uses this one URL".into());
            }
        }
        out.push(EngineRun {
            key: r.key.clone(),
            engine: r.engine,
            base_url: r.base_url.clone(),
            state,
            pid: r.pid,
            exit_code: r.exit_code,
            started_at: Some(r.started_at.clone()),
            command: r.command.clone(),
            last_lines,
            loaded_models: models,
            version: d.and_then(|d| d.version.clone()),
            can_restart: r.profile.is_some() && !router,
            note,
            context,
            slots: r.profile.as_ref().filter(|_| (r.pid.is_some() && !router) || routed).and_then(|p| p.parallel),
        });
    }
    for (i, d) in detected.iter().enumerate() {
        if claimed[i] || !d.running {
            continue;
        }
        out.push(EngineRun {
            key: format!("external:{}", d.base_url),
            engine: d.kind,
            base_url: d.base_url.clone(),
            state: RunState::External,
            pid: None,
            exit_code: None,
            started_at: None,
            command: vec![],
            last_lines: vec![],
            loaded_models: loaded(d),
            version: d.version.clone(),
            can_restart: false,
            note: d.note.clone(),
            context: loaded_context(d),
            slots: None,
        });
    }
    out
}

fn loaded(d: &EngineStatus) -> Vec<String> {
    d.models.iter().filter(|m| m.loaded && !m.embedding).map(|m| m.id.clone()).collect()
}

fn loaded_context(d: &EngineStatus) -> Option<u64> {
    d.models.iter().find(|m| m.loaded && !m.embedding).and_then(|m| m.context_length)
}

/// Keep at most `max` finished records per key (the newest), dropping older ones, so a crash
/// loop does not grow the list forever.
pub fn prune_finished(records: &mut Vec<ManagedRecord>, max_finished: usize) {
    records.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    let mut seen: std::collections::HashMap<String, usize> = Default::default();
    records.retain(|r| {
        if r.alive {
            return true;
        }
        let n = seen.entry(r.key.clone()).or_default();
        *n += 1;
        *n <= max_finished
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineModel;

    fn rec(key: &str, url: &str, alive: bool, code: Option<i32>, by_user: bool, at: &str) -> ManagedRecord {
        ManagedRecord {
            key: key.into(),
            engine: EngineKind::LlamaCpp,
            base_url: url.into(),
            pid: Some(42),
            command: vec!["llama-server".into()],
            started_at: at.into(),
            alive,
            exit_code: code,
            stopped_by_user: by_user,
            profile: None,
            loaded: vec![],
            server_started: false,
        }
    }

    fn up(url: &str, kind: EngineKind) -> EngineStatus {
        EngineStatus {
            kind,
            base_url: url.into(),
            running: true,
            version: Some("b11541".into()),
            models: vec![
                EngineModel { id: "qwen".into(), loaded: true, ..Default::default() },
                EngineModel { id: "embed".into(), loaded: true, embedding: true, ..Default::default() },
            ],
            note: None,
        }
    }

    #[test]
    fn classifies_each_state() {
        let r = rec("a", "http://127.0.0.1:8080", true, None, false, "1");
        let llama = up("http://127.0.0.1:8080", EngineKind::LlamaCpp);
        assert_eq!(classify(&r, Some(&llama)), RunState::Running);
        assert_eq!(classify(&r, None), RunState::Starting);
        assert_eq!(classify(&rec("a", "u", false, Some(1), false, "1"), None), RunState::Crashed);
        assert_eq!(classify(&rec("a", "u", false, None, false, "1"), None), RunState::Crashed, "killed by a signal");
        assert_eq!(classify(&rec("a", "u", false, Some(0), false, "1"), None), RunState::Stopped);
        assert_eq!(classify(&rec("a", "u", false, Some(1), true, "1"), None), RunState::Stopped);
        let mut lms = rec("lms", "u", false, None, false, "1");
        lms.pid = None;
        lms.engine = EngineKind::LmStudio;
        let lms_up = up("u", EngineKind::LmStudio);
        assert_eq!(classify(&lms, Some(&lms_up)), RunState::Running);
        assert_eq!(classify(&lms, None), RunState::Stopped);
        lms.stopped_by_user = true;
        assert_eq!(classify(&lms, Some(&lms_up)), RunState::Stopped);
        assert!(!lms.is_live());
    }

    #[test]
    fn a_profile_in_the_router_runs_once_the_router_lists_it_loaded() {
        let mut r = rec("qwen 32k", "http://127.0.0.1:9931", false, None, false, "1");
        r.pid = None;
        r.loaded = vec!["qwen-32k".into()];
        let mut router = up("http://127.0.0.1:9931", EngineKind::LlamaCpp);
        router.models = vec![EngineModel { id: "qwen-32k".into(), loaded: false, ..Default::default() }];
        assert_eq!(classify(&r, Some(&router)), RunState::Starting);
        router.models[0].loaded = true;
        assert_eq!(classify(&r, Some(&router)), RunState::Running);
        assert_eq!(classify(&r, None), RunState::Stopped, "the router is gone");
        r.stopped_by_user = true;
        assert_eq!(classify(&r, Some(&router)), RunState::Stopped);
    }

    #[test]
    fn a_routed_run_leaves_starting_when_the_router_fails_unloads_or_exits() {
        let url = "http://127.0.0.1:9931";
        let mut r = rec("qwen 32k", url, false, None, false, "1");
        r.pid = None;
        r.loaded = vec!["qwen-32k".into()];
        let mut router = up(url, EngineKind::LlamaCpp);
        let m = |status: &str, code: Option<i32>| EngineModel { id: "qwen-32k".into(), loaded: false, status: Some(status.into()), exit_code: code, ..Default::default() };
        router.models = vec![m("failed", Some(1))];
        assert_eq!(classify(&r, Some(&router)), RunState::Crashed);
        let run = &merge(&[r.clone()], &[router.clone()], |_| vec![], 5)[0];
        assert!(run.note.as_deref().unwrap().contains("exit code 1"), "{:?}", run.note);
        router.models = vec![m("unloaded", None)];
        assert_eq!(classify(&r, Some(&router)), RunState::Stopped);
        let run = &merge(&[r.clone()], &[router.clone()], |_| vec![], 5)[0];
        assert!(run.note.as_deref().unwrap().contains("unloaded by the llama.cpp router"), "{:?}", run.note);
        assert!(r.is_live(), "it loads again on the next request");
        router.models = vec![m("loading", None)];
        assert_eq!(classify(&r, Some(&router)), RunState::Starting);
        router.models = vec![EngineModel { id: "Qwen-32k".into(), loaded: true, ..Default::default() }];
        assert_eq!(classify(&r, Some(&router)), RunState::Stopped, "another id: router ids compare exactly");
        assert!(!crate::engines::start_guard::record_served(&r, &router));
        // The router exited under it.
        r.exit_code = Some(-1);
        assert!(!r.is_live());
        assert_eq!(classify(&r, Some(&router)), RunState::Crashed);
        let run = &merge(&[r.clone()], &[], |_| vec![], 5)[0];
        assert!(run.note.as_deref().unwrap().contains("router on :9931 exited"), "{:?}", run.note);
    }

    #[test]
    fn router_rows_show_their_own_models_and_context() {
        let url = "http://127.0.0.1:9931";
        let router_rec = rec(crate::engines::router::ROUTER_KEY, url, true, None, false, "1");
        let mut a = rec("small-a", url, false, None, false, "2");
        a.pid = None;
        a.loaded = vec!["small-a".into()];
        let mut router = up(url, EngineKind::LlamaCpp);
        router.models = vec![
            EngineModel { id: "small-a".into(), loaded: true, context_length: Some(8192), ..Default::default() },
            EngineModel { id: "small-b".into(), loaded: true, context_length: Some(32768), ..Default::default() },
        ];
        let runs = merge(&[router_rec.clone(), a], std::slice::from_ref(&router), |_| vec![], 5);
        assert_eq!(runs.len(), 2, "no external row for the router's own server");
        let run_a = runs.iter().find(|r| r.key == "small-a").unwrap();
        assert_eq!(run_a.loaded_models, vec!["small-a".to_string()]);
        assert_eq!(run_a.context, Some(8192));
        assert!(run_a.note.as_deref().unwrap().contains("llama.cpp router on :9931"));
        let r = runs.iter().find(|r| r.key == crate::engines::router::ROUTER_KEY).unwrap();
        assert_eq!(r.loaded_models.len(), 2);
        assert_eq!(r.context, None, "two models, no single context");
        assert!(!r.can_restart);
        // Only small-b left: the router row shows its context.
        router.models.remove(0);
        let runs = merge(&[router_rec], &[router], |_| vec![], 5);
        assert_eq!(runs[0].context, Some(32768));
    }

    fn with_model(mut r: ManagedRecord, model: &str) -> ManagedRecord {
        r.profile = Some(crate::profiles::Profile::from_toml(&format!("name = \"{}\"\nengine = \"llamacpp\"\nmodel = '{model}'\n", r.key)).unwrap());
        r
    }

    #[test]
    fn ready_means_its_own_server_with_its_own_model() {
        // The old llama-server on the port answers with another model: the new one is not ready,
        // whatever answers, and the other server stays listed as external.
        let r = with_model(rec("new", "http://127.0.0.1:9931", true, None, false, "2"), "C:/m/new-Q4_K_M.gguf");
        let mut old = up("http://127.0.0.1:9931", EngineKind::LlamaCpp);
        old.models = vec![EngineModel { id: "/C/m/old-Q8_0.gguf".into(), loaded: true, ..Default::default() }];
        assert_eq!(classify(&r, Some(&old)), RunState::Starting);
        let runs = merge(std::slice::from_ref(&r), std::slice::from_ref(&old), |_| vec![], 5);
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].state, RunState::Starting);
        assert!(runs[0].note.as_deref().unwrap().contains(":9931 is answered by another llama.cpp server"), "{:?}", runs[0].note);
        assert!(runs[0].loaded_models.is_empty());
        assert_eq!(runs[1].state, RunState::External);
        // Another engine on its port never makes it ready either.
        assert_eq!(classify(&r, Some(&up("http://127.0.0.1:9931", EngineKind::Ollama))), RunState::Starting);
        // Its own model: ready, with the context it reports and the slots it was started with.
        let mut mine = old.clone();
        mine.models = vec![EngineModel { id: "/C/m/new-Q4_K_M.gguf".into(), loaded: true, context_length: Some(8192), ..Default::default() }];
        let runs = merge(std::slice::from_ref(&r), std::slice::from_ref(&mine), |_| vec![], 5);
        assert_eq!((runs.len(), runs[0].state, runs[0].context, runs[0].slots), (1, RunState::Running, Some(8192), Some(1)));
        // Died while somebody else answers: said plainly.
        let dead = with_model(rec("new", "http://127.0.0.1:9931", false, Some(1), false, "2"), "C:/m/new-Q4_K_M.gguf");
        let runs = merge(&[dead], &[old], |_| vec!["error: couldn't bind HTTP server socket".to_string()], 5);
        assert_eq!(runs[0].state, RunState::Crashed);
        let note = runs[0].note.as_deref().unwrap();
        assert!(note.starts_with("The port is already in use") && note.contains("answered by another llama.cpp server, which does not run these settings"), "{note}");
    }

    #[test]
    fn merges_managed_and_external_engines() {
        let records = vec![
            rec("qwen-llama", "http://localhost:8080/", true, None, false, "2026-11-30T10:00:00Z"),
            rec("old", "http://127.0.0.1:8081", false, Some(1), false, "2026-11-30T09:00:00Z"),
        ];
        let detected = vec![up("http://127.0.0.1:8080", EngineKind::LlamaCpp), up("http://127.0.0.1:1234", EngineKind::LmStudio)];
        let logs = |k: &str| -> Vec<String> {
            if k == "old" { (0..30).map(|i| format!("line {i}")).chain(["CUDA error: out of memory".to_string()]).collect() } else { vec![] }
        };
        let runs = merge(&records, &detected, logs, 5);
        assert_eq!(runs.len(), 3);
        assert_eq!((runs[0].key.as_str(), runs[0].state), ("qwen-llama", RunState::Running));
        assert_eq!(runs[0].loaded_models, vec!["qwen"]);
        assert_eq!(runs[0].version.as_deref(), Some("b11541"));
        assert_eq!(runs[1].state, RunState::Crashed);
        assert_eq!(runs[1].last_lines.len(), 5);
        assert_eq!(runs[1].last_lines.last().unwrap(), "CUDA error: out of memory");
        assert!(runs[1].note.as_deref().unwrap().starts_with("Out of GPU memory"));
        assert_eq!((runs[2].engine, runs[2].state), (EngineKind::LmStudio, RunState::External));
        assert!(!runs[2].can_restart);
    }

    #[test]
    fn a_crashed_engine_does_not_claim_a_server_on_its_port() {
        let records = vec![rec("dead", "http://127.0.0.1:8080", false, Some(3), false, "1")];
        let runs = merge(&records, &[up("http://127.0.0.1:8080", EngineKind::Ollama)], |_| vec![], 10);
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].state, RunState::Crashed);
        assert_eq!(runs[0].note.as_deref(), Some("Exited with code 3. :8080 is answered by another Ollama server, which does not run these settings."));
        assert!(runs[0].loaded_models.is_empty());
        assert_eq!(runs[1].state, RunState::External);
    }

    #[test]
    fn crash_hints() {
        let l = |s: &str| vec![s.to_string()];
        assert!(crash_hint(&l("error: couldn't bind HTTP server socket")).unwrap().contains("port"));
        assert!(crash_hint(&l("llama_model_load: error loading model: unknown model architecture: 'x'")).unwrap().contains("model"));
        assert!(crash_hint(&l("ggml_backend_cuda_buffer_type_alloc_buffer: allocating 9000 MiB on device 0: cudaMalloc failed")).unwrap().contains("GPU memory"));
        assert_eq!(crash_hint(&l("all good")), None);
    }

    #[test]
    fn endpoints_and_pruning() {
        assert!(same_endpoint("http://localhost:8080/v1", "http://127.0.0.1:8080"));
        assert!(!same_endpoint("http://127.0.0.1:8080", "http://127.0.0.1:8081"));
        let mut v = vec![
            rec("a", "u", false, Some(1), false, "1"),
            rec("a", "u", false, Some(1), false, "3"),
            rec("a", "u", false, Some(1), false, "2"),
            rec("a", "u", true, None, false, "4"),
            rec("b", "u", false, Some(1), false, "1"),
        ];
        prune_finished(&mut v, 1);
        let keys: Vec<_> = v.iter().map(|r| (r.key.as_str(), r.started_at.as_str())).collect();
        assert_eq!(keys, vec![("a", "4"), ("a", "3"), ("b", "1")]);
    }
}
