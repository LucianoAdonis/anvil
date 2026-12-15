//! What a start should do, decided before anything is spawned.
//!
//! Every start path (an engine card's Launch, a profile's Start, Run on a model, Load in the
//! models drawer, Chat and Benchmarks) asks [`decide`] first. The caller looks at the port the
//! start would use ([`PortHolder`]: nothing, some other program, or an engine it identified),
//! passes every engine server it detected and Anvil's own records ([`ManagedRecord`]), and
//! carries out the answer. Pure, except [`port_is_free`] and [`something_listens`], the two
//! cheap checks the caller feeds in.
//!
//! Engines fall in two groups. LM Studio, Ollama and llama-swap take more models into one
//! running server ("multi-model"); llama.cpp, KoboldCpp, llamafile, MLX-LM and Strata serve the
//! one model they were started with ("single-model"). LM Studio and Ollama are one shared
//! instance per machine: a start attaches to the one already running unless it names another,
//! free port.
//!
//! Decision table, first matching row wins ("named port": the request or profile names a port;
//! otherwise the engine's default from [`default_start_port`] is examined):
//!
//! | # | Situation | Decision |
//! |---|---|---|
//! | 1 | The same run (profile name, or a quick launch; not a quick load into LM Studio) is live in Anvil, on the named port or with none named, with the same settings | [`StartDecision::Reuse`] (still loading counts) |
//! | 2 | The same run is live with other settings, or on another port | `Replace` when asked, else `Refuse` ("restart it to apply them") |
//! | 3 | LM Studio (any port named) or Ollama (no port named), and an instance answers anywhere | attach: `Reuse` (the model is loaded, or none was asked) or `Load` (never a second server) |
//! | 4 | Single-model engine, no port named, and the same engine already serves (or Anvil is starting) the model on another port | quick start: `Reuse`; profile start: `Refuse` (a second copy would load), `Replace` when Anvil owns it and it was asked |
//! | 5 | Nothing on the port, and no Anvil process starting there | `Start` |
//! | 6 | The same multi-model engine on the port | `Reuse` (loaded, or none asked) or `Load` (llama-swap loads on the first request: `Reuse`) |
//! | 7 | The same single-model engine on the port, serving the model (or none asked) | `Reuse`; `Replace` when Anvil owns it, the settings differ and it was asked |
//! | 8 | The same single-model engine on the port, serving another model | `Replace` when Anvil owns it and it was asked, else `Refuse` ("stop it first"), with the next free port |
//! | 9 | Another engine or another program on a named port | `Replace` when Anvil owns it and it was asked, else `Refuse` naming who holds it, with the next free port |
//! | 10 | Another engine or another program on the default port | `Start` on the next free port |
//!
//! Attaching to a server Anvil did not start says which of the profile's settings did not reach
//! it ([`attach_not_applied`]): Ollama takes its server settings only from the environment of
//! the process that serves.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::runstate::{same_endpoint, ManagedRecord};
use super::{EngineKind, EngineStatus};
use crate::profiles::Profile;

/// How far past a taken port the next free one is looked for.
pub const PORT_SPAN: u16 = 50;

/// Who answers on the port a start would use.
#[derive(Clone, Debug, PartialEq)]
pub enum PortHolder {
    /// Nothing accepts connections there.
    Free,
    /// Something accepts connections but did not answer as an LLM server (a web app, a database).
    Program,
    /// An engine server, as detection identified it.
    Engine(EngineStatus),
}

/// One start, as the caller describes it.
#[derive(Clone, Debug, PartialEq)]
pub struct StartRequest {
    pub engine: EngineKind,
    /// The run key: a profile name, or `<engine>-quick` for a launch without a profile.
    pub key: String,
    /// The port the request or profile names; `None` uses the engine's default.
    pub port: Option<u16>,
    /// The model to serve or load: a GGUF path or file name, an LM Studio key, an Ollama tag, an
    /// MLX folder. `None` when the start only needs the server (Ollama, llama-swap, LM Studio
    /// without a model).
    pub model: Option<String>,
    /// Stop the server Anvil started that is in the way, then start this one.
    pub replace: bool,
    /// The profile this start runs, compared with what a live run of the same key runs.
    pub settings: Option<Profile>,
}

/// What the caller found before deciding.
#[derive(Clone, Debug)]
pub struct Observed<'a> {
    /// The port examined: the named one, or the engine's default.
    pub port: u16,
    /// Who answers on it.
    pub holder: PortHolder,
    /// Every engine server detected, on any port.
    pub detected: &'a [EngineStatus],
    /// Anvil's records, live and finished.
    pub records: &'a [ManagedRecord],
}

/// What to do. Serialized with an `action` tag for the UI.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum StartDecision {
    /// Nothing is in the way: start on `port`. `note` says why the port differs from the default.
    Start { port: u16, note: Option<String> },
    /// The engine already serves what was asked: start nothing and use `base_url`. `owner` is the
    /// key of Anvil's run when Anvil started it.
    Reuse { base_url: String, owner: Option<String>, note: String },
    /// The engine's server runs without the model: load it there, never a second server.
    Load { base_url: String, owner: Option<String>, note: String },
    /// Stop Anvil's run `stop` first, then start on `port`.
    Replace { stop: String, port: u16, note: String },
    /// Start nothing. `reason` is shown as it is; `suggested_port` is free right now, and
    /// `can_replace` says that Anvil started what is in the way (so Replace can stop it).
    Refuse { reason: String, suggested_port: Option<u16>, can_replace: bool },
}

impl StartDecision {
    /// The plain-language line the UI shows for this decision.
    pub fn message(&self) -> Option<&str> {
        match self {
            StartDecision::Start { note, .. } => note.as_deref(),
            StartDecision::Reuse { note, .. } | StartDecision::Load { note, .. } | StartDecision::Replace { note, .. } => Some(note),
            StartDecision::Refuse { reason, .. } => Some(reason),
        }
    }
}

/// A llama.cpp router (`engines::router`), as detection reports it.
pub fn is_router_status(s: &EngineStatus) -> bool {
    s.kind == EngineKind::LlamaCpp && s.note.as_deref() == Some(super::identify::ROUTER_NOTE)
}

/// Anvil's router run, or a profile Anvil loaded into the router. A start that gets a server of
/// its own (a benchmark, a profile with `own_server`) never reuses or replaces these: the router
/// serves other models next to it and is not that start's to stop.
pub fn is_router_record(r: &ManagedRecord) -> bool {
    r.key == super::router::ROUTER_KEY || (r.engine == EngineKind::LlamaCpp && r.pid.is_none() && !r.loaded.is_empty())
}

/// Engines that take more models into one running server.
pub fn multi_model(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::LmStudio | EngineKind::Ollama | EngineKind::LlamaSwap | EngineKind::Msty | EngineKind::LocalAi | EngineKind::Lemonade)
}

/// LM Studio and Ollama: one instance per machine that every start attaches to.
pub fn attaches(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::LmStudio | EngineKind::Ollama)
}

/// Engines that serve the model they were started with, one per process.
pub fn single_model(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::LlamaCpp | EngineKind::KoboldCpp | EngineKind::Llamafile | EngineKind::MlxLm | EngineKind::Strata)
}

/// The port a start uses when it names none. llama-server listens on 9931 by default since
/// llama.cpp 0.7.0 (October 2026); llamafile, llama-swap and Strata keep 8080; Anvil starts
/// MLX-LM on 8090 (`mlx::DEFAULT_PORT`). Ollama's comes from `OLLAMA_HOST` (see [`ollama_base`]).
pub fn default_start_port(kind: EngineKind) -> u16 {
    match kind {
        EngineKind::LlamaCpp => 9931,
        EngineKind::LmStudio => 1234,
        EngineKind::Ollama => 11434,
        EngineKind::KoboldCpp => 5001,
        EngineKind::MlxLm => super::mlx::DEFAULT_PORT,
        _ => 8080,
    }
}

/// Ollama's address from the `OLLAMA_HOST` value Ollama itself reads (`0.0.0.0:11500`,
/// `127.0.0.1`, `http://host:port`), as a loopback base URL. Unset or unreadable: 11434.
pub fn ollama_base(ollama_host: Option<&str>) -> String {
    let port = ollama_host
        .map(|h| h.trim().trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/'))
        .filter(|h| !h.is_empty())
        .and_then(|h| h.rsplit_once(':').map(|(_, p)| p.to_string()))
        .and_then(|p| p.parse::<u16>().ok())
        .filter(|p| *p != 0)
        .unwrap_or(11434);
    format!("http://127.0.0.1:{port}")
}

/// The port in a base URL (`http://127.0.0.1:9931` is 9931).
pub fn port_of(url: &str) -> Option<u16> {
    let rest = url.trim().trim_end_matches('/').trim_end_matches("/v1");
    let host = rest.split("://").nth(1).unwrap_or(rest);
    let host = host.split('/').next().unwrap_or(host);
    host.rsplit_once(':').and_then(|(_, p)| p.parse().ok())
}

/// `http://127.0.0.1:<port>`.
pub fn local_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// The last path component, for messages: a model path names the user's folders.
pub fn short_model(model: &str) -> String {
    model.trim().trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(model).to_string()
}

fn norm_file(s: &str) -> String {
    let f = short_model(s).to_ascii_lowercase();
    f.strip_suffix(".gguf").map(str::to_string).unwrap_or(f)
}

fn norm_path(s: &str) -> String {
    s.trim().replace('\\', "/").trim_end_matches('/').to_ascii_lowercase()
}

/// Chat models a server reports as loaded.
pub fn loaded_chat(status: &EngineStatus) -> Vec<&str> {
    status.models.iter().filter(|m| m.loaded && !m.embedding).map(|m| m.id.as_str()).collect()
}

/// Whether a reported model id names `wanted`, by the engine's own naming: LM Studio keys with
/// or without the publisher and with a copy suffix (`key:2`), Ollama tags with or without
/// `:latest`, MLX folders and repo ids, and for llama.cpp-style servers the file name (the id
/// is the path given to `-m`; KoboldCpp reports `koboldcpp/<file stem>`).
pub fn same_model(kind: EngineKind, reported: &str, wanted: &str) -> bool {
    let (r, w) = (reported.trim(), wanted.trim());
    if r.is_empty() || w.is_empty() {
        return false;
    }
    if r.eq_ignore_ascii_case(w) {
        return true;
    }
    match kind {
        EngineKind::LmStudio => {
            let norm = |x: &str| {
                let x = x.to_ascii_lowercase();
                let x = match x.rsplit_once(':') {
                    Some((head, n)) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => head.to_string(),
                    _ => x,
                };
                x.rsplit('/').next().unwrap_or("").to_string()
            };
            norm(r) == norm(w)
        }
        EngineKind::Ollama | EngineKind::Msty => {
            let tag = |x: &str| x.to_ascii_lowercase().trim_end_matches(":latest").to_string();
            tag(r) == tag(w)
        }
        EngineKind::MlxLm => {
            let (r, w) = (norm_path(r), norm_path(w));
            r == w || r.ends_with(&format!("/{w}")) || w.ends_with(&format!("/{r}"))
        }
        _ => norm_file(r) == norm_file(w),
    }
}

/// Whether `status` reports `wanted` loaded as a chat model.
pub fn serves_model(status: &EngineStatus, wanted: &str) -> bool {
    status.running && loaded_chat(status).iter().any(|id| same_model(status.kind, id, wanted))
}

/// The model ids a server started from `profile` may report: the model (path or file), and an
/// `--alias` (or `-a`) set in its raw arguments or `[extra]` table.
pub fn expected_ids(profile: &Profile) -> Vec<String> {
    let mut out = vec![profile.model.clone()];
    let mut it = profile.args.iter();
    while let Some(a) = it.next() {
        if a == "--alias" || a == "-a" {
            if let Some(v) = it.next() {
                out.push(v.clone());
            }
        } else if let Some(v) = a.strip_prefix("--alias=") {
            out.push(v.to_string());
        }
    }
    for (k, v) in &profile.extra {
        if matches!(k.trim_start_matches('-'), "alias" | "a") {
            if let Some(s) = v.as_str() {
                out.push(s.to_string());
            }
        }
    }
    out.retain(|s| !s.trim().is_empty());
    out
}

/// The model a record's server must report before it counts as ready, or `None` when the
/// engine is ready as soon as it answers (Ollama and llama-swap load on demand, LM Studio's
/// server is not Anvil's process, and Strata names models its own way).
pub fn record_models(r: &ManagedRecord) -> Option<Vec<String>> {
    // A profile loaded into the llama.cpp router: ready once the router reports its id loaded.
    if r.pid.is_none() && r.engine == EngineKind::LlamaCpp && !r.loaded.is_empty() {
        return Some(r.loaded.clone());
    }
    if r.pid.is_none() || !single_model(r.engine) || r.engine == EngineKind::Strata {
        return None;
    }
    let ids = expected_ids(r.profile.as_ref()?);
    (!ids.is_empty()).then_some(ids)
}

/// Engine kinds detection can mix up for the same server (a llamafile whose build number does
/// not give it away identifies as llama.cpp).
pub fn same_engine(a: EngineKind, b: EngineKind) -> bool {
    a == b || matches!((a, b), (EngineKind::LlamaCpp, EngineKind::Llamafile) | (EngineKind::Llamafile, EngineKind::LlamaCpp))
}

/// Whether the server at a record's address is that record's own and serves its model: the
/// engine kind matches, and for single-model engines the reported model is the one it was
/// started with. Anything else answering there is somebody else's server.
pub fn record_served(r: &ManagedRecord, server: &EngineStatus) -> bool {
    if !server.running || !same_engine(r.engine, server.kind) {
        return false;
    }
    match record_models(r) {
        None => true,
        // Router ids are exact: `qwen` and `Qwen` are two models there.
        Some(ids) if r.is_routed() => loaded_chat(server).iter().any(|id| ids.iter().any(|w| w == id)),
        Some(ids) => loaded_chat(server).iter().any(|id| ids.iter().any(|w| same_model(server.kind, id, w))),
    }
}

/// The first port from `from` (inclusive, `span` ports at most) that no known server uses and
/// `is_free` accepts.
pub fn next_free_port(from: u16, span: u16, taken: &[u16], is_free: impl Fn(u16) -> bool) -> Option<u16> {
    (0..span).filter_map(|i| from.checked_add(i)).filter(|p| *p >= 1024).find(|p| !taken.contains(p) && is_free(*p))
}

/// The settings that matter for "is this the same run": everything but the name, and the port
/// when the new request names none.
pub fn same_settings(running: Option<&Profile>, wanted: Option<&Profile>, ignore_port: bool) -> bool {
    match (running, wanted) {
        (_, None) => true,
        (None, Some(_)) => false,
        (Some(a), Some(b)) => {
            let (mut a, mut b) = (a.clone(), b.clone());
            // The run key is not a setting.
            b.name = a.name.clone();
            if ignore_port || a.port.is_none() || b.port.is_none() {
                a.port = None;
                b.port = None;
            }
            a == b
        }
    }
}

/// The profile settings that cannot reach a server Anvil did not start, in plain words: for
/// Ollama, the variables `ollama serve` would have been given (it reads them only at start).
pub fn attach_not_applied(engine: EngineKind, settings: Option<&Profile>) -> Vec<String> {
    let Some(p) = settings else { return vec![] };
    match engine {
        EngineKind::Ollama => super::launch::ollama_env(p).into_iter().filter(|(k, _)| k != "OLLAMA_HOST").map(|(k, v)| format!("{k}={v}")).collect(),
        _ => vec![],
    }
}

fn who(kind: Option<EngineKind>, owner: Option<&ManagedRecord>) -> String {
    match (kind, owner) {
        (Some(k), Some(_)) => format!("{} (started by Anvil)", k.display_name()),
        (Some(k), None) => format!("{} (started outside Anvil)", k.display_name()),
        (None, Some(r)) => format!("{} (started by Anvil)", r.engine.display_name()),
        (None, None) => "another program (not an LLM server Anvil knows)".into(),
    }
}

/// Anvil's runs that hold something: a process that is alive, or an LM Studio server Anvil
/// started or loaded into (no process of Anvil's) while it still answers.
pub fn live_records<'a>(obs: &Observed<'a>) -> Vec<&'a ManagedRecord> {
    obs.records
        .iter()
        .filter(|r| r.alive || (r.is_live() && obs.detected.iter().any(|d| d.running && same_endpoint(&d.base_url, &r.base_url))))
        .collect()
}

/// Anvil's live run at `url`, if any (the newest).
pub fn live_owner<'a>(live: &[&'a ManagedRecord], url: &str) -> Option<&'a ManagedRecord> {
    live.iter().copied().filter(|r| same_endpoint(&r.base_url, url)).max_by(|a, b| a.started_at.cmp(&b.started_at))
}

/// What sits on the examined port: an identified server and/or Anvil's run there.
struct Occupant<'a> {
    kind: Option<EngineKind>,
    base_url: String,
    owner: Option<&'a ManagedRecord>,
    status: Option<&'a EngineStatus>,
}

impl Occupant<'_> {
    fn serves(&self, wanted: &str) -> bool {
        match (self.status, self.owner) {
            (Some(s), _) if s.running && self.kind.is_some_and(|k| same_engine(k, s.kind)) => serves_model(s, wanted),
            // Anvil's process is up but its server does not answer yet: what it was started with.
            (_, Some(r)) => r.profile.as_ref().is_some_and(|p| expected_ids(p).iter().any(|id| same_model(r.engine, id, wanted))),
            _ => false,
        }
    }

    fn models(&self) -> Vec<String> {
        if let Some(s) = self.status.filter(|s| s.running) {
            let l: Vec<String> = loaded_chat(s).into_iter().map(short_model).collect();
            if !l.is_empty() {
                return l;
            }
        }
        self.owner.and_then(|r| r.profile.as_ref()).map(|p| short_model(&p.model)).filter(|m| !m.is_empty()).into_iter().collect()
    }

    fn loading(&self) -> bool {
        self.owner.is_some() && self.status.is_none_or(|s| !s.running || !self.kind.is_some_and(|k| same_engine(k, s.kind)))
    }
}

fn model_list(models: &[String]) -> String {
    match models.len() {
        0 => "no model".into(),
        1 => models[0].clone(),
        _ => models.join(", "),
    }
}

/// Decide what a start does. `is_free(port)` says whether a port can be bound right now (the
/// caller binds `127.0.0.1:port` briefly); ports any detected server or live Anvil run uses are
/// never offered.
pub fn decide(req: &StartRequest, obs: &Observed<'_>, is_free: &dyn Fn(u16) -> bool) -> StartDecision {
    let name = req.engine.display_name();
    let named = req.port.is_some();
    let quick = crate::profiles::is_quick_launch(&req.key) || req.key.starts_with(&format!("{}-", crate::profiles::quick_launch_name(&engine_id(req.engine))));
    let want = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
    let detected_at = |url: &str| obs.detected.iter().find(|d| d.running && same_endpoint(&d.base_url, url));
    let live = live_records(obs);
    let mut taken: Vec<u16> = obs.detected.iter().filter(|d| d.running).filter_map(|d| port_of(&d.base_url)).collect();
    taken.extend(live.iter().filter_map(|r| port_of(&r.base_url)));
    let next_free = |from: u16| next_free_port(from, PORT_SPAN, &taken, is_free);
    let wants_model = |s: &EngineStatus| match want {
        None => true,
        Some(m) => serves_model(s, m) || (req.engine == EngineKind::LmStudio && !quick && serves_model(s, &req.key)),
    };

    // Row 4's lookup: the same single-model engine already serves (or Anvil is starting) the
    // model, on another port than one that was named.
    let served_elsewhere = || -> Option<(String, Option<&ManagedRecord>)> {
        let m = want?;
        if named || !single_model(req.engine) {
            return None;
        }
        obs.detected
            .iter()
            .find(|d| same_engine(d.kind, req.engine) && serves_model(d, m) && !is_router_status(d))
            .map(|d| (d.base_url.clone(), live_owner(&live, &d.base_url)))
            .or_else(|| {
                live.iter()
                    .copied()
                    .filter(|r| same_engine(r.engine, req.engine) && !is_router_record(r))
                    .find(|r| r.profile.as_ref().is_some_and(|p| expected_ids(p).iter().any(|id| same_model(r.engine, id, m))))
                    .map(|r| (r.base_url.clone(), Some(r)))
            })
    };
    let reuse_elsewhere = |url: String, owner: Option<&ManagedRecord>, m: &str| {
        let port = port_of(&url).unwrap_or(obs.port);
        let by = if owner.is_some() { "started by Anvil" } else { "started outside Anvil" };
        StartDecision::Reuse { base_url: url, owner: owner.map(|r| r.key.clone()), note: format!("{name} already serves {} on :{port} ({by}); nothing new was started.", short_model(m)) }
    };

    // 1 and 2: this run is live already. A quick load into LM Studio is not one run: each model
    // goes into the one server (row 3), whatever an earlier quick load put there.
    let same_run = !(req.engine == EngineKind::LmStudio && quick);
    if let Some(r) = live.iter().copied().filter(|r| same_run && r.key == req.key).max_by(|a, b| a.started_at.cmp(&b.started_at)) {
        let rport = port_of(&r.base_url).unwrap_or(obs.port);
        let here = !named || req.port == Some(rport);
        let answering = detected_at(&r.base_url).is_some_and(|s| record_served(r, s));
        if here && same_settings(r.profile.as_ref(), req.settings.as_ref(), !named) {
            let state = if answering || r.pid.is_none() { "is already running" } else { "is already starting" };
            return StartDecision::Reuse { base_url: r.base_url.clone(), owner: Some(r.key.clone()), note: format!("{} {state} on :{rport} (started by Anvil); nothing new was started.", run_label_start(&r.key, name)) };
        }
        // A profile in the llama.cpp router shares the router's port: its own server goes next to
        // the router, never onto the port the router keeps.
        let target = match req.port {
            Some(p) => p,
            None if is_router_record(r) => next_free(rport + 1).unwrap_or(rport + 1),
            None => rport,
        };
        if req.replace {
            return StartDecision::Replace { stop: r.key.clone(), port: target, note: format!("Stopping {} on :{rport} and starting it again with the new settings on :{target}.", run_label(&r.key, name)) };
        }
        // A quick launch of a model that another server already has: use that one (not this
        // run itself, which runs other settings).
        if quick {
            if let (Some((url, owner)), Some(m)) = (served_elsewhere(), want) {
                if !same_endpoint(&url, &r.base_url) {
                    return reuse_elsewhere(url, owner, m);
                }
            }
        }
        let other_model = want.is_some_and(|m| !r.profile.as_ref().is_some_and(|p| expected_ids(p).iter().any(|id| same_model(r.engine, id, m))));
        let suggested = if quick && here { next_free(rport + 1) } else { None };
        let reason = if quick && here && other_model {
            let running = r.profile.as_ref().map(|p| short_model(&p.model)).filter(|m| !m.is_empty()).unwrap_or_else(|| "another model".into());
            let tail = suggested.map(|p| format!(" port {p} for a second server")).unwrap_or_else(|| " another port".into());
            format!("{name} already runs {running} on :{rport} (a quick launch by Anvil). Replace it, stop it first, or use{tail}.")
        } else if here {
            format!("{} is already running on :{rport} with other settings. Restart it to apply them.", run_label_start(&r.key, name))
        } else {
            format!("{} is already running on :{rport}. Restart it to move it to :{target}.", run_label_start(&r.key, name))
        };
        return StartDecision::Refuse { reason, suggested_port: suggested, can_replace: true };
    }

    // 3: LM Studio and Ollama attach to the instance already running. LM Studio has one server
    // whatever port a profile names (`lms server start --port` does not open a second one).
    if attaches(req.engine) && (!named || req.engine == EngineKind::LmStudio) {
        let mut found: Vec<&EngineStatus> = obs.detected.iter().filter(|d| d.running && d.kind == req.engine).collect();
        found.sort_by_key(|d| port_of(&d.base_url) != Some(obs.port));
        if let Some(&s) = found.first() {
            return attach(req, obs, &live, s, wants_model(s), quick);
        }
    }

    // 4: the same single-model engine already serves (or Anvil is starting) this model elsewhere.
    if let (Some((url, owner)), Some(m)) = (served_elsewhere(), want) {
        if quick {
            return reuse_elsewhere(url, owner, m);
        }
        let port = port_of(&url).unwrap_or(obs.port);
        let by = if owner.is_some() { "started by Anvil" } else { "started outside Anvil" };
        if let (Some(r), true) = (owner, req.replace) {
            return StartDecision::Replace { stop: r.key.clone(), port, note: format!("Stopping {} on :{port} and starting {} with this profile instead.", run_label(&r.key, name), short_model(m)) };
        }
        let fix = if owner.is_some() { "Replace it with this profile, stop it first, or use" } else { "Stop it first, or use" };
        let suggested = next_free(obs.port);
        let tail = suggested.map(|p| format!(" port {p} to load a second copy")).unwrap_or_else(|| " another port".into());
        return StartDecision::Refuse {
            reason: format!("{name} already serves {} on :{port} ({by}); starting this profile would load a second copy. {fix}{tail}.", short_model(m)),
            suggested_port: suggested,
            can_replace: owner.is_some(),
        };
    }

    // What sits on the examined port.
    let url = local_url(obs.port);
    let owner = live_owner(&live, &url);
    let occupant = match (&obs.holder, owner) {
        (PortHolder::Free, None) => None,
        (PortHolder::Free, Some(r)) | (PortHolder::Program, Some(r)) => Some(Occupant { kind: Some(r.engine), base_url: url.clone(), owner: Some(r), status: None }),
        (PortHolder::Program, None) => Some(Occupant { kind: None, base_url: url.clone(), owner: None, status: None }),
        (PortHolder::Engine(s), o) => {
            let status = obs.detected.iter().find(|d| d.running && same_endpoint(&d.base_url, &s.base_url)).unwrap_or(s);
            // Anvil knows what it started there better than identification of a server that is
            // still loading (llama-server answers 503 then).
            let kind = match o {
                Some(r) if !same_engine(r.engine, status.kind) => Some(r.engine),
                _ => Some(status.kind),
            };
            Some(Occupant { kind, base_url: status.base_url.clone(), owner: o, status: Some(status) })
        }
    };

    // 5: nothing there.
    let Some(occ) = occupant else {
        return StartDecision::Start { port: obs.port, note: None };
    };
    let held_by = who(occ.kind, occ.owner);
    // The llama.cpp router on the default port is not a server this start can reuse or replace:
    // a start of its own moves to the next free port (row 10).
    let router = occ.owner.is_some_and(is_router_record) || occ.status.is_some_and(is_router_status);
    let held_by = if router { "the llama.cpp router".to_string() } else { held_by };
    let same = !router && occ.kind.is_some_and(|k| same_engine(k, req.engine));

    if same && multi_model(req.engine) {
        // 6 (LM Studio and Ollama on a named port land here too).
        if let Some(s) = occ.status {
            if attaches(req.engine) {
                return attach(req, obs, &live, s, wants_model(s), quick);
            }
        }
        let by = if occ.owner.is_some() { "started by Anvil" } else { "started outside Anvil" };
        let note = if req.engine == EngineKind::LlamaSwap {
            format!("llama-swap is already running on :{} ({by}); it starts each model on its first request. Nothing new was started.", obs.port)
        } else {
            format!("{name} is already running on :{} ({by}); nothing new was started.", obs.port)
        };
        return StartDecision::Reuse { base_url: occ.base_url, owner: occ.owner.map(|r| r.key.clone()), note };
    }

    if same {
        let loading = occ.loading();
        let by = if occ.owner.is_some() { "started by Anvil" } else { "started outside Anvil" };
        // 7: it serves the model (or none was asked).
        if want.is_none_or(|m| occ.serves(m)) {
            let differs = occ.owner.is_some_and(|r| !same_settings(r.profile.as_ref(), req.settings.as_ref(), !named));
            if let (true, true, Some(r)) = (differs, req.replace, occ.owner) {
                return StartDecision::Replace { stop: r.key.clone(), port: obs.port, note: format!("Stopping {} on :{} and starting it again with this profile.", run_label(&r.key, name), obs.port) };
            }
            let what = model_list(&occ.models());
            let mut note = if loading {
                format!("{name} is already starting on :{} with {what} ({by}); nothing new was started.", obs.port)
            } else {
                format!("{name} already serves {what} on :{} ({by}); nothing new was started.", obs.port)
            };
            if req.settings.is_some() && !quick && (occ.owner.is_none() || differs) {
                note.push_str(if occ.owner.is_some() { " It runs with other settings: restart it with this profile to apply yours." } else { " This profile's settings were not applied to it: stop it and Start again to apply them." });
            }
            return StartDecision::Reuse { base_url: occ.base_url, owner: occ.owner.map(|r| r.key.clone()), note };
        }
        // 8: another model.
        if let (Some(r), true) = (occ.owner, req.replace) {
            return StartDecision::Replace { stop: r.key.clone(), port: obs.port, note: format!("Stopping {} ({}) on :{} and starting {} there.", run_label(&r.key, name), model_list(&occ.models()), obs.port, short_model(want.unwrap_or_default())) };
        }
        let suggested = next_free(obs.port + 1);
        let fix = if occ.owner.is_some() { "Replace it, stop it first, or use" } else { "Stop it first, or use" };
        let tail = suggested.map(|p| format!(" port {p} for a second server")).unwrap_or_else(|| " another port".into());
        return StartDecision::Refuse {
            reason: format!("{name} on :{} is {} {} ({by}). {fix}{tail}.", obs.port, if loading { "starting with" } else { "serving" }, model_list(&occ.models())),
            suggested_port: suggested,
            can_replace: occ.owner.is_some(),
        };
    }

    // 9: another engine or program on a port that was named.
    if named {
        if let (Some(r), true, false) = (occ.owner, req.replace, router) {
            return StartDecision::Replace { stop: r.key.clone(), port: obs.port, note: format!("Stopping {} on :{} and starting {name} there.", run_label(&r.key, r.engine.display_name()), obs.port) };
        }
        let suggested = next_free(obs.port + 1);
        let tail = suggested.map(|p| format!("Use port {p}, or stop it first.")).unwrap_or_else(|| "Stop it first, or pick another port.".into());
        return StartDecision::Refuse { reason: format!("Port {} is held by {held_by}. {tail}", obs.port), suggested_port: suggested, can_replace: occ.owner.is_some() && !router };
    }

    // 10: the default port is taken: the next free one.
    match next_free(obs.port + 1) {
        Some(p) => StartDecision::Start { port: p, note: Some(format!("Port {} is used by {held_by}, so {name} starts on :{p}.", obs.port)) },
        None => StartDecision::Refuse {
            reason: format!("Port {} is used by {held_by}, and no port from {} to {} is free.", obs.port, obs.port + 1, obs.port.saturating_add(PORT_SPAN)),
            suggested_port: None,
            can_replace: occ.owner.is_some() && !router,
        },
    }
}

/// What row 3 adds when LM Studio holds the model under another name than the profile's: it was
/// loaded some other way. The app replaces it with the settings that actually differ when LM
/// Studio lists them (`effective::lmstudio_differences`).
pub const LOADED_WITH_OTHER_SETTINGS: &str = " It was loaded with other settings, so this profile's context, slots and GPU settings were not applied: reload it to apply them.";

/// Rows 3 and 6 for LM Studio and Ollama: use the running instance, loading the model into it
/// when it is not there yet.
fn attach(req: &StartRequest, obs: &Observed<'_>, live: &[&ManagedRecord], s: &EngineStatus, has_model: bool, quick: bool) -> StartDecision {
    let name = req.engine.display_name();
    let port = port_of(&s.base_url).unwrap_or(obs.port);
    let owner = live_owner(live, &s.base_url);
    let by = if owner.is_some() { "started by Anvil" } else { "started outside Anvil" };
    let mut extra = String::new();
    if let Some(p) = req.port.filter(|p| *p != port) {
        extra.push_str(&format!(" The profile names :{p}, but {name} runs one server, and it is on :{port}."));
    }
    if owner.is_none() {
        let missed = attach_not_applied(req.engine, req.settings.as_ref());
        if !missed.is_empty() {
            extra = format!(
                " {name} was already running, so these settings of the profile were not applied: {}. Quit the {name} app and Start again to apply them, or give the profile another port.",
                missed.join(", ")
            );
        }
    }
    let want = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
    match want {
        Some(m) if !has_model => StartDecision::Load {
            base_url: s.base_url.clone(),
            owner: owner.map(|r| r.key.clone()),
            note: format!("{name} is already running on :{port} ({by}); Anvil loads {} into it instead of starting a second server.{extra}", short_model(m)),
        },
        Some(m) => {
            let mut note = format!("{} is already loaded in {name} on :{port} ({by}); nothing new was started.{extra}", short_model(m));
            if req.engine == EngineKind::LmStudio && req.settings.is_some() && !quick && !s.models.iter().any(|x| x.loaded && same_model(EngineKind::LmStudio, &x.id, &req.key)) {
                note.push_str(LOADED_WITH_OTHER_SETTINGS);
            }
            StartDecision::Reuse { base_url: s.base_url.clone(), owner: owner.map(|r| r.key.clone()), note }
        }
        None => StartDecision::Reuse { base_url: s.base_url.clone(), owner: owner.map(|r| r.key.clone()), note: format!("{name} is already running on :{port} ({by}); nothing new was started.{extra}") },
    }
}

fn engine_id(kind: EngineKind) -> String {
    serde_json::to_value(kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

/// A run key as people read it in the middle of a sentence: a profile name in quotes, or "a
/// quick launch of X".
fn run_label(key: &str, engine_name: &str) -> String {
    if crate::profiles::is_quick_run_key(key) {
        format!("a quick launch of {engine_name}")
    } else {
        format!("profile \"{key}\"")
    }
}

/// [`run_label`] at the start of a sentence.
fn run_label_start(key: &str, engine_name: &str) -> String {
    let label = run_label(key, engine_name);
    let mut c = label.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

/// The run key for a start: a second quick launch of the same engine on another named port gets
/// its own key (`llamacpp-quick-9932`), so the first one keeps its logs and Stop.
pub fn run_key(key: &str, port: Option<u16>, records: &[ManagedRecord]) -> String {
    let Some(p) = port else { return key.to_string() };
    if !crate::profiles::is_quick_launch(key) {
        return key.to_string();
    }
    match records.iter().find(|r| r.is_live() && r.key == key) {
        Some(r) if port_of(&r.base_url) != Some(p) => format!("{key}-{p}"),
        _ => key.to_string(),
    }
}

/// Secret-bearing flags whose value is never written to a log or shown.
pub const SECRET_FLAGS: &[&str] = &["--api-key", "--hf-token", "-hft", "--password", "--token", "--admin-key", "--ssl-key-password"];

/// The arguments with the value of every secret flag (`--api-key KEY`, `--api-key=KEY`) replaced
/// by `***`, for console headers, logs and anything shown.
pub fn mask_secrets(args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut hide_next = false;
    for a in args {
        if hide_next {
            out.push("***".to_string());
            hide_next = false;
            continue;
        }
        if let Some((flag, _)) = a.split_once('=') {
            if SECRET_FLAGS.contains(&flag) {
                out.push(format!("{flag}=***"));
                continue;
            }
        }
        hide_next = SECRET_FLAGS.contains(&a.as_str());
        out.push(a.clone());
    }
    out
}

/// Whether `127.0.0.1:port` can be bound right now (nothing else holds it).
pub fn port_is_free(port: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Whether something accepts TCP connections on `127.0.0.1:port` within `timeout`.
pub fn something_listens(port: u16, timeout: Duration) -> bool {
    std::net::TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], port)), timeout).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineModel;

    /// A profile as its TOML file says it (so these tests do not depend on the struct's fields).
    fn profile_with(name: &str, engine: EngineKind, model: &str, port: Option<u16>, more: &str) -> Profile {
        let port = port.map(|p| format!("port = {p}\n")).unwrap_or_default();
        Profile::from_toml(&format!("name = \"{name}\"\nengine = \"{}\"\nmodel = '{model}'\n{port}{more}\n", engine_id(engine))).unwrap()
    }

    fn profile(name: &str, engine: EngineKind, model: &str, port: Option<u16>) -> Profile {
        profile_with(name, engine, model, port, "")
    }

    fn rec(key: &str, engine: EngineKind, port: u16, model: &str) -> ManagedRecord {
        ManagedRecord {
            key: key.into(),
            engine,
            base_url: local_url(port),
            pid: Some(4000 + port as u32),
            command: vec![],
            started_at: "2026-12-06T10:00:00Z".into(),
            alive: true,
            exit_code: None,
            stopped_by_user: false,
            profile: Some(profile(key, engine, model, Some(port))),
            loaded: vec![],
            server_started: false,
        }
    }

    fn server(kind: EngineKind, port: u16, loaded: &[&str]) -> EngineStatus {
        EngineStatus {
            kind,
            base_url: local_url(port),
            running: true,
            version: None,
            models: loaded.iter().map(|id| EngineModel { id: id.to_string(), loaded: true, ..Default::default() }).collect(),
            note: None,
        }
    }

    fn req(engine: EngineKind, key: &str, port: Option<u16>, model: Option<&str>) -> StartRequest {
        StartRequest { engine, key: key.into(), port, model: model.map(str::to_string), replace: false, settings: None }
    }

    fn quick(engine: EngineKind, port: Option<u16>, model: Option<&str>) -> StartRequest {
        let key = crate::profiles::quick_launch_name(&engine_id(engine));
        let mut r = req(engine, &key, port, model);
        r.settings = Some(profile(&key, engine, model.unwrap_or(""), port));
        r
    }

    fn holder(detected: &[EngineStatus], port: u16) -> PortHolder {
        detected.iter().find(|d| port_of(&d.base_url) == Some(port)).cloned().map(PortHolder::Engine).unwrap_or(PortHolder::Free)
    }

    fn run(r: &StartRequest, detected: &[EngineStatus], records: &[ManagedRecord]) -> StartDecision {
        run_with(r, detected, records, None)
    }

    fn run_with(r: &StartRequest, detected: &[EngineStatus], records: &[ManagedRecord], program_on: Option<u16>) -> StartDecision {
        let port = r.port.unwrap_or_else(|| default_start_port(r.engine));
        let h = if program_on == Some(port) { PortHolder::Program } else { holder(detected, port) };
        let busy: Vec<u16> = program_on.into_iter().collect();
        decide(r, &Observed { port, holder: h, detected, records }, &|p| !busy.contains(&p))
    }

    const GGUF: &str = "C:/Users/me/Anvil/models/unsloth/Q/Qwen3.6-UD-Q4_K_XL.gguf";
    const OTHER: &str = "C:/models/gemma-3-4b-Q4_K_M.gguf";

    /// Anvil's router on 9931 with `loaded` in memory, and the run of each loaded profile.
    fn router_on_9931(loaded: &[&str]) -> (EngineStatus, Vec<ManagedRecord>) {
        let mut s = server(EngineKind::LlamaCpp, 9931, loaded);
        s.note = Some(crate::engines::identify::ROUTER_NOTE.into());
        let mut router = rec(crate::engines::router::ROUTER_KEY, EngineKind::LlamaCpp, 9931, "");
        router.profile.as_mut().unwrap().model.clear();
        let mut recs = vec![router];
        for id in loaded {
            let mut r = rec(id, EngineKind::LlamaCpp, 9931, GGUF);
            r.pid = None;
            r.alive = false;
            r.loaded = vec![id.to_string()];
            recs.push(r);
        }
        (s, recs)
    }

    #[test]
    fn a_start_of_its_own_moves_past_the_router() {
        let (s, recs) = router_on_9931(&["Qwen3.6-UD-Q4_K_XL"]);
        // The router serves the same file under its preset name: a benchmark start still gets a
        // server of its own on the next port, never the router and never "Replace".
        match run(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[s.clone()], &recs) {
            StartDecision::Start { port, note } => {
                assert_eq!(port, 9932);
                assert!(note.unwrap().contains("the llama.cpp router"));
            }
            other => panic!("{other:?}"),
        }
        match run(&quick(EngineKind::LlamaCpp, Some(9931), Some(OTHER)), &[s], &recs) {
            StartDecision::Refuse { can_replace, suggested_port, .. } => {
                assert!(!can_replace, "Replace would stop the router and every model in it");
                assert_eq!(suggested_port, Some(9932));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn replace_of_a_routed_profile_starts_next_to_the_router() {
        let (s, recs) = router_on_9931(&["qwen"]);
        let mut r = req(EngineKind::LlamaCpp, "qwen", None, Some(GGUF));
        let mut own = profile("qwen", EngineKind::LlamaCpp, GGUF, None);
        own.own_server = true;
        r.settings = Some(own);
        r.replace = true;
        match run(&r, &[s], &recs) {
            StartDecision::Replace { stop, port, note } => {
                assert_eq!(stop, "qwen");
                assert_eq!(port, 9932, "never the router's own port: {note}");
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn row5_nothing_there_starts_on_the_default_port() {
        assert_eq!(run(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[], &[]), StartDecision::Start { port: 9931, note: None });
        assert_eq!(run(&quick(EngineKind::MlxLm, None, Some("/m/mlx/q-4bit")), &[], &[]), StartDecision::Start { port: 8090, note: None });
        assert_eq!(run(&quick(EngineKind::KoboldCpp, Some(5005), Some(GGUF)), &[], &[]), StartDecision::Start { port: 5005, note: None });
    }

    #[test]
    fn row1_the_same_run_is_reused_and_never_started_twice() {
        let records = [rec("llamacpp-quick", EngineKind::LlamaCpp, 9931, GGUF)];
        let d = run(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[server(EngineKind::LlamaCpp, 9931, &["/C/Users/me/Anvil/models/unsloth/Q/Qwen3.6-UD-Q4_K_XL.gguf"])], &records);
        let StartDecision::Reuse { base_url, owner, note } = d else { panic!("{d:?}") };
        assert_eq!((base_url.as_str(), owner.as_deref()), ("http://127.0.0.1:9931", Some("llamacpp-quick")));
        assert!(note.contains("already running on :9931"), "{note}");
        // Still loading (nothing answers yet): reused as well, said so.
        let d = run(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[], &records);
        assert!(matches!(&d, StartDecision::Reuse { note, .. } if note.contains("already starting")), "{d:?}");
        // A profile started again with the same settings.
        let mut p = rec("coder", EngineKind::LlamaCpp, 9931, GGUF);
        p.profile = Some(profile("coder", EngineKind::LlamaCpp, GGUF, Some(9931)));
        let mut r = req(EngineKind::LlamaCpp, "coder", Some(9931), Some(GGUF));
        r.settings = p.profile.clone();
        assert!(matches!(run(&r, &[], &[p]), StartDecision::Reuse { .. }));
    }

    #[test]
    fn row2_the_same_run_with_other_settings_restarts_only_when_asked() {
        let records = [rec("coder", EngineKind::LlamaCpp, 9931, GGUF)];
        let mut r = req(EngineKind::LlamaCpp, "coder", None, Some(GGUF));
        r.settings = Some(profile_with("coder", EngineKind::LlamaCpp, GGUF, None, "context = 32768"));
        let d = run(&r, &[], &records);
        assert_eq!(
            d,
            StartDecision::Refuse { reason: "Profile \"coder\" is already running on :9931 with other settings. Restart it to apply them.".into(), suggested_port: None, can_replace: true }
        );
        r.replace = true;
        assert!(matches!(run(&r, &[], &records), StartDecision::Replace { stop, port: 9931, .. } if stop == "coder"));
        // Moving a running profile to another port is a restart too.
        let mut moved = req(EngineKind::LlamaCpp, "coder", Some(9940), Some(GGUF));
        moved.settings = Some(profile("coder", EngineKind::LlamaCpp, GGUF, Some(9940)));
        assert!(matches!(run(&moved, &[], &records), StartDecision::Refuse { reason, can_replace: true, .. } if reason.contains("Restart it to move it to :9940")));
    }

    #[test]
    fn row2_a_quick_launch_of_another_model_offers_replace_or_a_second_port() {
        // The models drawer's Start on model B while a quick launch serves model A.
        let a = rec("llamacpp-quick", EngineKind::LlamaCpp, 9931, GGUF);
        let served = [server(EngineKind::LlamaCpp, 9931, &[GGUF])];
        let d = run(&quick(EngineKind::LlamaCpp, None, Some(OTHER)), &served, &[a.clone()]);
        assert_eq!(
            d,
            StartDecision::Refuse {
                reason: "llama.cpp already runs Qwen3.6-UD-Q4_K_XL.gguf on :9931 (a quick launch by Anvil). Replace it, stop it first, or use port 9932 for a second server.".into(),
                suggested_port: Some(9932),
                can_replace: true,
            }
        );
        // "Use port 9932": a second quick launch with its own key.
        assert_eq!(run_key("llamacpp-quick", Some(9932), &[a.clone()]), "llamacpp-quick-9932");
        let mut second = quick(EngineKind::LlamaCpp, Some(9932), Some(OTHER));
        second.key = "llamacpp-quick-9932".into();
        assert_eq!(run(&second, &served, &[a.clone()]), StartDecision::Start { port: 9932, note: None });
        // Once B runs there, asking for B again without a port finds it instead of refusing.
        let mut b = rec("llamacpp-quick-9932", EngineKind::LlamaCpp, 9932, OTHER);
        b.started_at = "2026-12-06T10:05:00Z".into();
        let both = [server(EngineKind::LlamaCpp, 9931, &[GGUF]), server(EngineKind::LlamaCpp, 9932, &[OTHER])];
        let d = run(&quick(EngineKind::LlamaCpp, None, Some(OTHER)), &both, &[a.clone(), b]);
        assert!(matches!(&d, StartDecision::Reuse { base_url, owner: Some(o), .. } if base_url == "http://127.0.0.1:9932" && o == "llamacpp-quick-9932"), "{d:?}");
        // The same model with another context is not a reuse of the running quick launch.
        let mut longer = quick(EngineKind::LlamaCpp, None, Some(GGUF));
        longer.settings = Some(profile_with("llamacpp-quick", EngineKind::LlamaCpp, GGUF, None, "context = 32768"));
        assert!(matches!(run(&longer, &served, &[a]), StartDecision::Refuse { reason, can_replace: true, .. } if reason.contains("with other settings")));
    }

    #[test]
    fn row3_lm_studio_and_ollama_attach_to_the_running_instance() {
        // LM Studio serves on 1235 (the owner's setup); a start without a port finds it there.
        let lms = server(EngineKind::LmStudio, 1235, &[]);
        let d = run(&quick(EngineKind::LmStudio, None, Some("qwen3.6-35b-a3b")), &[lms.clone()], &[]);
        let StartDecision::Load { base_url, note, .. } = &d else { panic!("{d:?}") };
        assert_eq!(base_url, "http://127.0.0.1:1235");
        assert!(note.contains("instead of starting a second server"), "{note}");
        let loaded = server(EngineKind::LmStudio, 1235, &["qwen/qwen3.6-35b-a3b:2"]);
        assert!(matches!(run(&quick(EngineKind::LmStudio, None, Some("qwen3.6-35b-a3b")), &[loaded], &[]), StartDecision::Reuse { .. }));
        assert!(matches!(run(&quick(EngineKind::LmStudio, None, None), &[lms], &[]), StartDecision::Reuse { .. }));
        // No LM Studio running: start its server on the default port.
        assert_eq!(run(&quick(EngineKind::LmStudio, None, Some("x")), &[], &[]), StartDecision::Start { port: 1234, note: None });
        // A profile naming 1234 while LM Studio serves on 1235 loads there and says so.
        let mut named = req(EngineKind::LmStudio, "coder-lms", Some(1234), Some("qwen3.6-35b-a3b"));
        named.settings = Some(profile("coder-lms", EngineKind::LmStudio, "qwen3.6-35b-a3b", Some(1234)));
        let d = run(&named, &[server(EngineKind::LmStudio, 1235, &[])], &[]);
        assert!(matches!(&d, StartDecision::Load { base_url, note, .. } if base_url == "http://127.0.0.1:1235" && note.contains("names :1234")), "{d:?}");
    }

    #[test]
    fn row3_attaching_to_ollama_says_which_settings_did_not_apply() {
        let tray = server(EngineKind::Ollama, 11434, &[]);
        let mut r = req(EngineKind::Ollama, "ollama-long", None, None);
        r.settings = Some(profile_with("ollama-long", EngineKind::Ollama, "qwen3:4b", None, "parallel = 4"));
        let d = run(&r, &[tray.clone()], &[]);
        let StartDecision::Reuse { note, owner: None, .. } = &d else { panic!("{d:?}") };
        assert!(note.contains("started outside Anvil"), "{note}");
        assert!(note.contains("OLLAMA_NUM_PARALLEL=4") && note.contains("Quit the Ollama app and Start again"), "{note}");
        // A free port named in the profile starts a second Ollama there, which does take them.
        r.port = Some(11500);
        assert_eq!(run(&r, &[tray.clone()], &[]), StartDecision::Start { port: 11500, note: None });
        // Ollama on the named port: attach again.
        r.port = Some(11434);
        assert!(matches!(run(&r, &[tray], &[]), StartDecision::Reuse { .. }));
    }

    #[test]
    fn row4_a_model_already_served_elsewhere_is_reused_or_refused_for_a_profile() {
        let elsewhere = server(EngineKind::LlamaCpp, 9932, &[GGUF]);
        let d = run(&quick(EngineKind::LlamaCpp, None, Some("Qwen3.6-UD-Q4_K_XL.gguf")), &[elsewhere.clone()], &[]);
        assert!(matches!(&d, StartDecision::Reuse { base_url, note, .. } if base_url.ends_with(":9932") && note.contains("started outside Anvil")), "{d:?}");
        // A profile would load a second copy: refused, with a free port for a deliberate second one.
        let mut r = req(EngineKind::LlamaCpp, "coder", None, Some(GGUF));
        r.settings = Some(profile("coder", EngineKind::LlamaCpp, GGUF, None));
        let d = run(&r, &[elsewhere], &[]);
        let StartDecision::Refuse { reason, suggested_port, can_replace } = &d else { panic!("{d:?}") };
        assert!(reason.contains("second copy"), "{reason}");
        assert_eq!((*suggested_port, *can_replace), (Some(9931), false));
        // Anvil is still starting the same model on another port: reused, not started twice.
        let starting = [rec("llamacpp-quick", EngineKind::LlamaCpp, 9935, GGUF)];
        let mut r = quick(EngineKind::LlamaCpp, None, Some(GGUF));
        r.key = "llamacpp-quick-9940".into();
        assert!(matches!(run(&r, &[], &starting), StartDecision::Reuse { base_url, .. } if base_url.ends_with(":9935")));
    }

    #[test]
    fn row6_a_running_multi_model_server_loads_instead_of_starting_again() {
        let swap = server(EngineKind::LlamaSwap, 8080, &[]);
        let d = run(&quick(EngineKind::LlamaSwap, None, None), &[swap], &[]);
        assert!(matches!(&d, StartDecision::Reuse { note, .. } if note.contains("first request")), "{d:?}");
        let lms = server(EngineKind::LmStudio, 1240, &[]);
        let d = run(&quick(EngineKind::LmStudio, Some(1240), Some("gemma-3-4b")), &[lms], &[]);
        assert!(matches!(d, StartDecision::Load { .. }), "{d:?}");
    }

    #[test]
    fn row7_the_same_model_on_the_port_is_reused_with_a_note_about_settings() {
        let ext = server(EngineKind::LlamaCpp, 9931, &[GGUF]);
        let mut r = req(EngineKind::LlamaCpp, "coder", Some(9931), Some(GGUF));
        r.settings = Some(profile("coder", EngineKind::LlamaCpp, GGUF, Some(9931)));
        let d = run(&r, &[ext], &[]);
        assert!(matches!(&d, StartDecision::Reuse { owner: None, note, .. } if note.contains("settings were not applied")), "{d:?}");
        // KoboldCpp reports `koboldcpp/<file stem>`.
        let kobold = server(EngineKind::KoboldCpp, 5001, &["koboldcpp/gemma-3-4b-Q4_K_M"]);
        assert!(matches!(run(&quick(EngineKind::KoboldCpp, None, Some(OTHER)), &[kobold], &[]), StartDecision::Reuse { .. }));
        // Owned by another run with other settings: Replace when asked.
        let owned = [rec("llamacpp-quick", EngineKind::LlamaCpp, 9931, GGUF)];
        r.settings = Some(profile_with("coder", EngineKind::LlamaCpp, GGUF, Some(9931), "context = 32768"));
        assert!(matches!(run(&r, &[server(EngineKind::LlamaCpp, 9931, &[GGUF])], &owned), StartDecision::Reuse { note, .. } if note.contains("restart it with this profile")));
        r.replace = true;
        let d = run(&r, &[server(EngineKind::LlamaCpp, 9931, &[GGUF])], &owned);
        assert!(matches!(&d, StartDecision::Replace { stop, port: 9931, .. } if stop == "llamacpp-quick"), "{d:?}");
    }

    #[test]
    fn row8_another_model_on_the_port_is_refused_or_replaced() {
        let ext = server(EngineKind::LlamaCpp, 9931, &[OTHER]);
        let d = run(&quick(EngineKind::LlamaCpp, Some(9931), Some(GGUF)), &[ext.clone()], &[]);
        assert_eq!(
            d,
            StartDecision::Refuse {
                reason: "llama.cpp on :9931 is serving gemma-3-4b-Q4_K_M.gguf (started outside Anvil). Stop it first, or use port 9932 for a second server.".into(),
                suggested_port: Some(9932),
                can_replace: false,
            }
        );
        // With no port named, the default port is examined the same way (never a silent second server).
        assert!(matches!(run(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[ext], &[]), StartDecision::Refuse { suggested_port: Some(9932), .. }));
        // Anvil's own: Replace stops it first.
        let owned = [rec("gemma", EngineKind::LlamaCpp, 9931, OTHER)];
        let mut r = quick(EngineKind::LlamaCpp, None, Some(GGUF));
        assert!(matches!(run(&r, &[server(EngineKind::LlamaCpp, 9931, &[OTHER])], &owned), StartDecision::Refuse { can_replace: true, .. }));
        r.replace = true;
        assert!(matches!(run(&r, &[server(EngineKind::LlamaCpp, 9931, &[OTHER])], &owned), StartDecision::Replace { stop, .. } if stop == "gemma"));
        // MLX replaces its own server with another folder only when asked.
        let mlx = [rec("mlxlm-quick", EngineKind::MlxLm, 8090, "/m/mlx/a-4bit")];
        let mut m = quick(EngineKind::MlxLm, None, Some("/m/mlx/b-4bit"));
        m.key = "mlx-other".into();
        m.replace = true;
        assert!(matches!(run(&m, &[server(EngineKind::MlxLm, 8090, &["/m/mlx/a-4bit"])], &mlx), StartDecision::Replace { .. }));
    }

    #[test]
    fn row9_another_engine_on_a_named_port_is_refused_naming_it() {
        let ollama = server(EngineKind::Ollama, 9931, &[]);
        let d = run(&quick(EngineKind::LlamaCpp, Some(9931), Some(GGUF)), &[ollama], &[]);
        assert_eq!(
            d,
            StartDecision::Refuse { reason: "Port 9931 is held by Ollama (started outside Anvil). Use port 9932, or stop it first.".into(), suggested_port: Some(9932), can_replace: false }
        );
        let d = run_with(&quick(EngineKind::KoboldCpp, Some(5000), Some(GGUF)), &[], &[], Some(5000));
        assert!(matches!(&d, StartDecision::Refuse { reason, suggested_port: Some(5001), .. } if reason.contains("another program")), "{d:?}");
    }

    #[test]
    fn row10_a_taken_default_port_moves_to_the_next_free_one() {
        let swap = server(EngineKind::LlamaSwap, 8080, &[]);
        let d = run(&quick(EngineKind::Llamafile, None, Some(GGUF)), &[swap, server(EngineKind::LlamaCpp, 8081, &[OTHER])], &[]);
        assert_eq!(d, StartDecision::Start { port: 8082, note: Some("Port 8080 is used by llama-swap (started outside Anvil), so llamafile starts on :8082.".into()) });
        let d = run_with(&quick(EngineKind::LlamaCpp, None, Some(GGUF)), &[], &[], Some(9931));
        assert!(matches!(d, StartDecision::Start { port: 9932, .. }), "{d:?}");
    }

    #[test]
    fn an_anvil_process_still_loading_holds_its_port() {
        // llama-server answers 503 while it loads, which identifies as a generic server; Anvil
        // knows what it started there.
        let records = [rec("gemma", EngineKind::LlamaCpp, 9931, OTHER)];
        let loading = EngineStatus { kind: EngineKind::OpenAiCompatible, base_url: local_url(9931), running: true, version: None, models: vec![], note: None };
        let d = run(&quick(EngineKind::LlamaCpp, Some(9931), Some(GGUF)), &[loading], &records);
        assert!(matches!(&d, StartDecision::Refuse { reason, can_replace: true, .. } if reason.contains("starting with gemma-3-4b-Q4_K_M.gguf")), "{d:?}");
        // Free on the wire (not bound yet), Anvil's process is there: still taken.
        let d = run(&quick(EngineKind::Strata, Some(9931), Some("qwen")), &[], &records);
        assert!(matches!(&d, StartDecision::Refuse { reason, .. } if reason.contains("held by llama.cpp (started by Anvil)")), "{d:?}");
    }

    #[test]
    fn model_names_match_the_way_each_engine_reports_them() {
        assert!(same_model(EngineKind::LlamaCpp, "/C/models/Qwen3.5-4B-Q4_K_M.gguf", "C:\\models\\Qwen3.5-4B-Q4_K_M.gguf"));
        assert!(same_model(EngineKind::KoboldCpp, "koboldcpp/Qwen3-8B-Q4_K_M", "D:/m/Qwen3-8B-Q4_K_M.gguf"));
        assert!(!same_model(EngineKind::LlamaCpp, "/m/a.gguf", "/m/b.gguf"));
        assert!(same_model(EngineKind::Ollama, "qwen3:latest", "qwen3"));
        assert!(!same_model(EngineKind::Ollama, "qwen3:8b", "qwen3:4b"));
        assert!(same_model(EngineKind::LmStudio, "qwen/qwen3-4b:2", "Qwen3-4B"));
        assert!(same_model(EngineKind::MlxLm, "/Users/me/Anvil/models/mlx/mlx-community/Qwen3-1.7B-4bit", "mlx-community/Qwen3-1.7B-4bit"));
        assert!(!same_model(EngineKind::LlamaCpp, "", "x"));
        let p = profile_with("a", EngineKind::LlamaCpp, GGUF, None, "args = [\"--alias\", \"coder\"]");
        assert_eq!(expected_ids(&p), vec![GGUF.to_string(), "coder".to_string()]);
    }

    #[test]
    fn free_ports_skip_known_servers_and_bound_ones() {
        assert_eq!(next_free_port(9931, 50, &[9931, 9932], |_| true), Some(9933));
        assert_eq!(next_free_port(9931, 50, &[], |p| p != 9931), Some(9932));
        assert_eq!(next_free_port(9931, 3, &[], |_| false), None);
        assert_eq!(next_free_port(65534, 50, &[], |p| p == 65535), Some(65535));
        assert_eq!(next_free_port(80, 3, &[], |_| true), None, "never a privileged port");
    }

    #[test]
    fn the_loopback_checks_see_a_bound_port() {
        let l = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(!port_is_free(port));
        assert!(something_listens(port, Duration::from_millis(250)));
        drop(l);
    }

    #[test]
    fn addresses_and_quick_keys() {
        assert_eq!(ollama_base(None), "http://127.0.0.1:11434");
        assert_eq!(ollama_base(Some("0.0.0.0:11500")), "http://127.0.0.1:11500");
        assert_eq!(ollama_base(Some("http://127.0.0.1:11600/")), "http://127.0.0.1:11600");
        assert_eq!(ollama_base(Some("127.0.0.1")), "http://127.0.0.1:11434");
        assert_eq!(port_of("http://localhost:9931/v1"), Some(9931));
        assert_eq!(port_of("http://example.org"), None);
        let records = [rec("llamacpp-quick", EngineKind::LlamaCpp, 9931, GGUF)];
        assert_eq!(run_key("llamacpp-quick", Some(9932), &records), "llamacpp-quick-9932");
        assert_eq!(run_key("llamacpp-quick", Some(9931), &records), "llamacpp-quick");
        assert_eq!(run_key("llamacpp-quick", None, &records), "llamacpp-quick");
        assert_eq!(run_key("coder", Some(9932), &records), "coder");
        assert_eq!(default_start_port(EngineKind::LlamaCpp), 9931);
        assert_eq!(default_start_port(EngineKind::Llamafile), 8080);
    }

    #[test]
    fn secrets_are_masked_in_what_is_shown() {
        let args: Vec<String> = ["-m", "a.gguf", "--api-key", "sk-123", "--port", "9931", "--hf-token=hf_abc", "--password", "pw"].iter().map(|s| s.to_string()).collect();
        assert_eq!(mask_secrets(&args), vec!["-m", "a.gguf", "--api-key", "***", "--port", "9931", "--hf-token=***", "--password", "***"]);
        assert_eq!(mask_secrets(&["--api-key".to_string()]), vec!["--api-key"]);
    }
}
