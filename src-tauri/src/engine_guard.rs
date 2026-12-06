//! Every engine start goes through here before anything is spawned: one detection sweep, a look
//! at the port the start would use, and `anvil_core::engines::start_guard::decide`. Starts take
//! `RunningEngines::start_lock` around this and the spawn, so two starts never both find the
//! same port free. The decision table and its tests live in `start_guard`.

use std::time::Duration;

use anvil_core::engines::runstate::ManagedRecord;
use anvil_core::engines::start_guard::{self, Observed, PortHolder, StartDecision, StartRequest};
use anvil_core::engines::{detect, launch, EngineKind, EngineStatus};
use anvil_core::profiles::Profile;
use anvil_core::{Error, Result};
use serde::Serialize;

use crate::AppState;

/// How long a TCP connect to a local port may take before it counts as nothing listening
/// (a listening port accepts at once; Windows takes about a second to refuse a closed one).
pub const LISTEN_CHECK: Duration = Duration::from_millis(250);

/// The address Ollama uses on this machine: `OLLAMA_HOST` from Anvil's environment (the
/// variable Ollama itself reads), or 11434.
pub fn ollama_env_base() -> String {
    start_guard::ollama_base(std::env::var("OLLAMA_HOST").ok().as_deref())
}

/// The port a profile names: its `port`, or for Ollama the `OLLAMA_HOST` it sets.
pub fn named_port(p: &Profile) -> Option<u16> {
    if p.engine == EngineKind::Ollama && p.env.contains_key("OLLAMA_HOST") {
        return Some(launch::ollama_port(p));
    }
    p.port
}

/// The model a start serves or loads, as the guard compares it. Ollama starts only the server,
/// and llama-swap's "model" is its config file.
pub fn guard_model(p: &Profile) -> Option<String> {
    match p.engine {
        EngineKind::Ollama | EngineKind::LlamaSwap => None,
        _ => Some(p.model.trim().to_string()).filter(|m| !m.is_empty()),
    }
}

/// The port a start examines: the one it names, or the engine's default (Ollama: its
/// `OLLAMA_HOST`).
pub fn examined_port(engine: EngineKind, named: Option<u16>) -> u16 {
    named.unwrap_or_else(|| match engine {
        EngineKind::Ollama => start_guard::port_of(&ollama_env_base()).unwrap_or(11434),
        _ => start_guard::default_start_port(engine),
    })
}

/// Whether a port can take a new server: it binds, and nothing accepts connections there (a
/// server bound to every address does not always stop a bind to 127.0.0.1).
pub fn port_takes_a_server(port: u16) -> bool {
    start_guard::port_is_free(port) && !start_guard::something_listens(port, LISTEN_CHECK)
}

/// Who answers on `port`: a server the sweep found there, else a direct look (connect, then
/// identify what answers).
pub async fn holder(state: &AppState, port: u16, detected: &[EngineStatus]) -> PortHolder {
    if let Some(s) = detected.iter().find(|d| d.running && detect::is_loopback(&d.base_url) && start_guard::port_of(&d.base_url) == Some(port)) {
        return PortHolder::Engine(s.clone());
    }
    let listens = tokio::task::spawn_blocking(move || start_guard::something_listens(port, LISTEN_CHECK)).await.unwrap_or(false);
    if !listens {
        return PortHolder::Free;
    }
    let url = start_guard::local_url(port);
    let client = detect::loopback_client(Duration::from_secs(3));
    match detect::probe_url(&client, &url, crate::engine_extras::key_for(state, &url).as_deref()).await {
        Ok(Some(s)) => PortHolder::Engine(s),
        _ => PortHolder::Program,
    }
}

/// A decision and the port it examined.
pub struct Guarded {
    pub decision: StartDecision,
    pub port: u16,
}

/// Look, then decide. Call with `start_lock` held when the decision is carried out.
pub async fn decide(state: &AppState, req: StartRequest) -> Result<Guarded> {
    let detected = crate::engine_extras::sweep(state).await?;
    let records = state.running.records();
    let port = examined_port(req.engine, req.port);
    let holder = holder(state, port, &detected).await;
    tokio::task::spawn_blocking(move || {
        let decision = start_guard::decide(&req, &Observed { port, holder, detected: &detected, records: &records }, &port_takes_a_server);
        Guarded { decision, port }
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))
}

/// The request for starting `profile` (its name is the run key).
pub fn request(profile: &Profile, replace: bool) -> StartRequest {
    StartRequest { engine: profile.engine, key: profile.name.clone(), port: named_port(profile), model: guard_model(profile), replace, settings: Some(profile.clone()) }
}

/// The run key and the profile renamed to it: a second quick launch of the same engine on
/// another named port gets its own key, so the first keeps its logs and Stop. LM Studio and
/// Ollama are one instance per machine and keep the profile's name.
pub fn keyed(profile: &Profile, records: &[ManagedRecord]) -> Profile {
    let mut p = profile.clone();
    if !start_guard::attaches(p.engine) {
        p.name = start_guard::run_key(&profile.name, named_port(profile), records);
    }
    p
}

/// What a start would do, for the UI to show before (or after a refused) start.
#[derive(Serialize)]
pub struct Preflight {
    #[serde(flatten)]
    pub decision: StartDecision,
    /// The port examined: the one named, or the engine's default.
    pub examined_port: u16,
    /// The engine's default port.
    pub default_port: u16,
    /// The run key the start would use.
    pub key: String,
    /// The one-line message for the decision.
    pub message: Option<String>,
}

pub async fn preflight(state: &AppState, profile: &Profile, replace: bool) -> Result<Preflight> {
    let p = keyed(profile, &state.running.records());
    let g = decide(state, request(&p, replace)).await?;
    Ok(Preflight {
        message: g.decision.message().map(str::to_string),
        decision: g.decision,
        examined_port: g.port,
        default_port: examined_port(profile.engine, None),
        key: p.name,
    })
}

/// Wait until nothing listens on `port` any more (a stopped server can take a moment to let
/// go of it), up to `max`. True when it is free.
pub async fn wait_port_free(port: u16, max: Duration) -> bool {
    let until = std::time::Instant::now() + max;
    loop {
        let free = tokio::task::spawn_blocking(move || port_takes_a_server(port)).await.unwrap_or(false);
        if free {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
