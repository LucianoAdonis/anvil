//! Engine status: what Anvil started (and what became of it) merged with what answers on the
//! local ports.
//!
//! - `running`: a process Anvil started is alive and its server answers.
//! - `starting`: alive, but the server does not answer yet (loading a model).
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
}

/// `http://localhost:8080/` and `http://127.0.0.1:8080` are the same server.
pub fn same_endpoint(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches('/').trim_end_matches("/v1").replace("://localhost", "://127.0.0.1").to_ascii_lowercase();
    norm(a) == norm(b)
}

/// The state of one managed engine, given whether its server answers.
pub fn classify(r: &ManagedRecord, answering: bool) -> RunState {
    if r.pid.is_none() {
        return if answering && !r.stopped_by_user { RunState::Running } else { RunState::Stopped };
    }
    if r.alive {
        return if answering { RunState::Running } else { RunState::Starting };
    }
    if r.stopped_by_user || r.exit_code == Some(0) {
        RunState::Stopped
    } else {
        RunState::Crashed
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
        let state = classify(r, hit.is_some());
        let live = matches!(state, RunState::Running | RunState::Starting);
        if live {
            if let Some(i) = hit {
                claimed[i] = true;
            }
        }
        let lines = logs(&r.key);
        let last_lines: Vec<String> = lines[lines.len().saturating_sub(tail)..].to_vec();
        let note = match state {
            RunState::Crashed => Some(crash_hint(&last_lines).unwrap_or_else(|| match r.exit_code {
                Some(c) => format!("Exited with code {c}."),
                None => "Exited unexpectedly.".into(),
            })),
            RunState::Starting => Some("Started; the server is not answering yet (loading the model).".into()),
            RunState::Stopped if r.pid.is_some() && !r.stopped_by_user => Some("Exited.".into()),
            _ => None,
        };
        let d = hit.filter(|_| live).map(|i| &detected[i]);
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
            loaded_models: d.map(loaded).unwrap_or_default(),
            version: d.and_then(|d| d.version.clone()),
            can_restart: r.profile.is_some(),
            note,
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
        });
    }
    out
}

fn loaded(d: &EngineStatus) -> Vec<String> {
    d.models.iter().filter(|m| m.loaded && !m.embedding).map(|m| m.id.clone()).collect()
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
        assert_eq!(classify(&r, true), RunState::Running);
        assert_eq!(classify(&r, false), RunState::Starting);
        assert_eq!(classify(&rec("a", "u", false, Some(1), false, "1"), false), RunState::Crashed);
        assert_eq!(classify(&rec("a", "u", false, None, false, "1"), false), RunState::Crashed, "killed by a signal");
        assert_eq!(classify(&rec("a", "u", false, Some(0), false, "1"), false), RunState::Stopped);
        assert_eq!(classify(&rec("a", "u", false, Some(1), true, "1"), false), RunState::Stopped);
        let mut lms = rec("lms", "u", false, None, false, "1");
        lms.pid = None;
        assert_eq!(classify(&lms, true), RunState::Running);
        assert_eq!(classify(&lms, false), RunState::Stopped);
        lms.stopped_by_user = true;
        assert_eq!(classify(&lms, true), RunState::Stopped);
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
        assert_eq!(runs[0].note.as_deref(), Some("Exited with code 3."));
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
