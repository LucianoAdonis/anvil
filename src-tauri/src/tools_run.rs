//! Tools page and tool calls: MCP servers (catalog, `<Anvil home>/tools.json`, prerequisites,
//! install, test), client configs, skills, and the tool-calling loop the Chat page runs.
//!
//! Loop runs have their own ids (from 1,000,000 up) and events: `tools://event` for each step,
//! tool call, decision and result, and `tools://done` at the end. A call that needs approval waits
//! for `agent_approve`; after 10 minutes without an answer it is denied.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anvil_core::integrations::{self, WriteOutcome};
use anvil_core::tools::access::{self, Draft, Restriction};
use anvil_core::tools::agent::{self, Approver, CallView, LoopEvent, LoopOptions, LoopOutcome, OpenAiBackend, SessionRunner, ToolSupport};
use anvil_core::tools::catalog::{self, Catalog, Prereq};
use anvil_core::tools::clients::{self, ClientConfig, ClientInfo, McpClient, RenderOptions, TargetOs};
use anvil_core::tools::config::{self, LaunchSpec, ServerSetting, ToolsConfig};
use anvil_core::tools::mcp::{self, McpSession, Sessions, TestReport};
use anvil_core::tools::skills::{self, Skill};
use anvil_core::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::oneshot;

use crate::AppState;

/// One writer at a time for tools.json and the skills folder.
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

fn load_config(state: &State<'_, AppState>) -> Result<ToolsConfig> {
    config::load(&config::path(&state.store.root))
}

#[derive(Serialize)]
pub struct ToolsView {
    pub catalog: Catalog,
    pub config: ToolsConfig,
    pub revision: String,
    /// Effective destinations, including user-supplied database and daemon addresses.
    pub network: HashMap<String, catalog::Network>,
    pub home: String,
    /// Problems per configured server id (empty when it can start).
    pub problems: HashMap<String, Vec<String>>,
    /// Risks that do not block a server (an allowed folder holding keys), per server id.
    pub warnings: HashMap<String, Vec<String>>,
}

fn view(state: &State<'_, AppState>, cfg: ToolsConfig) -> ToolsView {
    let catalog = catalog::bundled();
    let problems = cfg.servers.iter().map(|s| (s.id.clone(), config::problems(s, catalog.servers.iter().find(|e| e.id == s.id)))).collect();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
    let warnings = cfg.servers.iter().map(|s| (s.id.clone(), config::warnings(s, home.as_deref()))).filter(|(_, w)| !w.is_empty()).collect();
    let network = cfg.servers.iter().map(|s| (s.id.clone(), access::network(s, catalog.servers.iter().find(|e| e.id == s.id)))).collect();
    ToolsView { catalog, revision: cfg.revision(), network, config: cfg, home: state.store.root.display().to_string(), problems, warnings }
}

/// The catalog, the user's setup and what keeps each server from starting.
#[tauri::command]
pub fn tools_view(state: State<'_, AppState>) -> Result<ToolsView> {
    Ok(view(&state, load_config(&state)?))
}

/// Inspect a draft without starting it, writing tools.json or reading environment values back.
#[tauri::command(async)]
pub fn tools_setting_review(setting: ServerSetting) -> Draft {
    access::review(&setting, &catalog::bundled(), anvil_core::tools::home_dir().as_deref())
}

fn update(state: &State<'_, AppState>, revision: &str, change: impl FnOnce(&mut ToolsConfig) -> Result<()>) -> Result<ToolsView> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = config::path(&state.store.root);
    let mut cfg = config::load(&path)?;
    cfg.require_current(revision)?;
    change(&mut cfg)?;
    // Recheck after validation, including any filesystem lookups.
    config::load(&path)?.require_current(revision)?;
    config::save(&path, &cfg)?;
    // Chats start their servers again with the new settings.
    tauri::async_runtime::spawn(close_pooled());
    Ok(view(state, cfg))
}

#[tauri::command(async)]
pub fn tools_setting_save(state: State<'_, AppState>, setting: ServerSetting, revision: String) -> Result<ToolsView> {
    update(&state, &revision, |cfg| {
        let catalog = catalog::bundled();
        if setting.enabled {
            config::launch_spec(&setting, &catalog)?;
        } else if cfg.get(&setting.id).is_none() && catalog.servers.iter().all(|e| e.id != setting.id) && setting.custom.is_none() {
            return Err(Error::Invalid(format!("{} is not in the catalog", setting.id)));
        }
        cfg.upsert(setting);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn tools_setting_remove(state: State<'_, AppState>, id: String, revision: String) -> Result<ToolsView> {
    update(&state, &revision, |cfg| {
        cfg.servers.retain(|s| s.id != id);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn tools_restrict(state: State<'_, AppState>, action: Restriction, revision: String) -> Result<ToolsView> {
    update(&state, &revision, |cfg| {
        cfg.restrict(action, &catalog::bundled());
        Ok(())
    })
}

/// Node.js, uv, Docker, Python and Deno: found or not, and their versions.
#[tauri::command]
pub async fn tools_prereqs() -> Vec<Prereq> {
    tauri::async_runtime::spawn_blocking(|| catalog::RUNTIMES.iter().map(|(p, label, url)| catalog::check_program(p, label, url)).collect())
        .await
        .unwrap_or_default()
}

#[derive(Serialize)]
pub struct InstallPlan {
    pub id: String,
    /// None when there is nothing to install ahead (the first start fetches it).
    pub command: Option<Vec<String>>,
    pub line: Option<String>,
    /// Programs it needs that are not on PATH.
    pub missing: Vec<String>,
    pub note: String,
}

fn plan_for(id: &str) -> Result<InstallPlan> {
    let catalog = catalog::bundled();
    let entry = catalog.servers.iter().find(|e| e.id == id).ok_or_else(|| Error::Invalid(format!("{id} is not in the catalog")))?;
    let command = catalog::install_command(entry);
    let mut needed: Vec<String> = catalog::required_programs(entry);
    if let Some(c) = &command {
        needed.push(c[0].clone());
    }
    needed.dedup();
    let missing: Vec<String> = needed.into_iter().filter(|p| anvil_core::engines::install::which(p).is_none()).collect();
    let note = match entry.runtime {
        catalog::Runtime::Npx => "Downloads the package into npm's cache in your user folder; npx starts it from there.",
        catalog::Runtime::Uvx => "Installs the package as a uv tool in your user folder (no administrator rights).",
        catalog::Runtime::Docker => "Pulls the container image; Docker must be running.",
        _ => "Installs the program for your user only.",
    };
    Ok(InstallPlan { id: id.into(), line: command.as_ref().map(|c| catalog::command_line(&c[0], &c[1..])), command, missing, note: note.into() })
}

/// The exact command that installs a server, shown before anything runs.
#[tauri::command]
pub fn tools_install_plan(id: String) -> Result<InstallPlan> {
    plan_for(&id)
}

#[derive(Serialize)]
pub struct InstallOutcome {
    pub ok: bool,
    pub line: String,
    pub output: Vec<String>,
}

/// Run the install command from `tools_install_plan`. `confirmed` must be true: the UI shows the
/// command and the user pressed Install. The command is rebuilt here; the UI never sends one.
#[tauri::command]
pub async fn tools_install(id: String, confirmed: bool) -> Result<InstallOutcome> {
    if !confirmed {
        return Err(Error::Invalid("show the command and confirm first".into()));
    }
    let plan = plan_for(&id)?;
    let cmd = plan.command.ok_or_else(|| Error::Invalid("this server has nothing to install ahead; it is fetched on first start".into()))?;
    if !plan.missing.is_empty() {
        return Err(Error::Invalid(format!("install {} first", plan.missing.join(", "))));
    }
    let line = plan.line.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let program = anvil_core::engines::install::which(&cmd[0]).unwrap_or_else(|| cmd[0].clone().into());
        let mut c = std::process::Command::new(program);
        c.args(&cmd[1..]).stdin(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        let out = c.output().map_err(|e| Error::Other(format!("could not run {}: {e}", cmd[0])))?;
        let text = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
        let lines: Vec<String> = text.lines().map(str::to_string).collect();
        Ok(InstallOutcome { ok: out.status.success(), line, output: lines[lines.len().saturating_sub(60)..].to_vec() })
    })
    .await
    .map_err(|e| Error::Other(e.to_string()))?
}

#[derive(Serialize)]
pub struct LaunchPreview {
    pub id: String,
    pub revision: String,
    pub network: catalog::Network,
    pub exceptions: Vec<String>,
    pub line: String,
    /// Variable names only; values stay on the Rust side.
    pub env: Vec<String>,
}

/// The command a server starts with, for showing before Test.
#[tauri::command]
pub fn tools_launch_preview(state: State<'_, AppState>, id: String) -> Result<LaunchPreview> {
    let cfg = load_config(&state)?;
    let spec = spec_for(&cfg, &id)?;
    Ok(LaunchPreview { id, revision: cfg.revision(), line: spec.display_line(), env: spec.env.keys().cloned().collect(), network: spec.network, exceptions: spec.auto_approve })
}

fn spec_for(cfg: &ToolsConfig, id: &str) -> Result<LaunchSpec> {
    let catalog = catalog::bundled();
    let setting = cfg.get(id).cloned().unwrap_or(ServerSetting { id: id.into(), ..Default::default() });
    config::launch_spec(&setting, &catalog)
}

#[derive(Serialize)]
pub struct Discovery {
    #[serde(flatten)]
    report: TestReport,
    approval: Vec<access::Approval>,
}

/// Start a server, list its tools over MCP and stop it. The user pressed Test after seeing the
/// command. First starts can download the package, so this allows two minutes.
#[tauri::command]
pub async fn tools_test(state: State<'_, AppState>, id: String, revision: String) -> Result<Discovery> {
    let cfg = load_config(&state)?;
    cfg.require_current(&revision)?;
    let spec = spec_for(&cfg, &id)?;
    let report = mcp::test_server(&spec, Duration::from_secs(120)).await;
    let trusted = catalog::bundled().servers.iter().any(|s| s.id == id);
    let approval = access::approval(&spec, &report.tools, trusted);
    Ok(Discovery { report, approval })
}

#[tauri::command]
pub fn tools_clients() -> Vec<ClientInfo> {
    clients::clients()
}

fn render_client(state: &State<'_, AppState>, client: McpClient, include_secrets: bool) -> Result<ClientConfig> {
    let cfg = load_config(state)?;
    let (specs, _bad) = config::enabled_specs(&cfg, &catalog::bundled());
    Ok(clients::render(client, &specs, RenderOptions { os: TargetOs::current(), include_secrets }))
}

/// MCP settings for one client, from the enabled servers.
#[tauri::command]
pub fn tools_client_render(state: State<'_, AppState>, client: McpClient, include_secrets: bool) -> Result<ClientConfig> {
    render_client(&state, client, include_secrets)
}

fn client_file(state: State<'_, AppState>, client: McpClient, include_secrets: bool, path: &str, file: Option<usize>)
    -> Result<(std::path::PathBuf, integrations::GeneratedFile)> {
    let rendered = render_client(&state, client, include_secrets)?;
    let generated = rendered.files.into_iter().nth(file.unwrap_or(0)).ok_or_else(|| Error::Invalid("nothing to save".into()))?;
    let home = anvil_core::tools::home_dir().ok_or_else(|| Error::Other("no home folder".into()))?;
    Ok((integrations::expand_home(path.trim(), &home), generated))
}

#[tauri::command(async)]
pub fn tools_client_review(state: State<'_, AppState>, client: McpClient, include_secrets: bool, path: String, file: Option<usize>)
    -> Result<(integrations::review::Review, integrations::GeneratedFile)> {
    let (target, generated) = client_file(state, client, include_secrets, &path, file)?;
    Ok((integrations::review::inspect(&target, &generated)?, generated))
}

#[tauri::command(async)]
pub fn tools_client_write(state: State<'_, AppState>, client: McpClient, include_secrets: bool, path: String, file: Option<usize>, revision: String)
    -> Result<WriteOutcome> {
    let (target, generated) = client_file(state, client, include_secrets, &path, file)?;
    integrations::review::apply(&target, &generated, &revision)
}

#[derive(Serialize)]
pub struct SkillsView {
    pub skills: Vec<Skill>,
    /// Files that did not parse, as messages.
    pub broken: Vec<String>,
    pub dir: String,
}

#[tauri::command]
pub fn skills_list(state: State<'_, AppState>) -> Result<SkillsView> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (skills, broken) = skills::list(&state.store.root)?;
    Ok(SkillsView { skills, broken, dir: skills::dir(&state.store.root).display().to_string() })
}

#[tauri::command]
pub fn skill_save(state: State<'_, AppState>, skill: Skill) -> Result<Skill> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    skills::save(&state.store.root, skill)
}

#[tauri::command]
pub fn skill_delete(state: State<'_, AppState>, id: String) -> Result<()> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    skills::delete(&state.store.root, &id)
}

/// Whether the model calls tools, as far as the engine says.
#[tauri::command]
pub async fn tools_model_support(base_url: String, engine: String, model: String) -> ToolSupport {
    agent::tool_support(&base_url, &engine, &model).await
}

// ---------------------------------------------------------------------------------------------
// The tool loop.

#[derive(Default)]
struct Runs {
    next: AtomicU64,
    cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    approvals: Mutex<HashMap<(u64, String), oneshot::Sender<bool>>>,
}

fn runs() -> &'static Runs {
    static RUNS: OnceLock<Runs> = OnceLock::new();
    RUNS.get_or_init(|| Runs { next: AtomicU64::new(1_000_000), ..Default::default() })
}

#[derive(Deserialize)]
pub struct AgentRequest {
    pub base_url: String,
    pub model: String,
    /// The engine advertised this model as remote, even through a loopback gateway.
    #[serde(default)]
    pub remote_model: bool,
    /// An opt-in prompt for every MCP call, including local read-only tools.
    #[serde(default)]
    pub confirm_all: bool,
    #[serde(default)]
    pub tools_revision: Option<String>,
    /// OpenAI chat messages (text or content parts), ending with the user's turn.
    pub messages: Vec<Value>,
    /// Server ids from tools.json; each must be enabled.
    pub servers: Vec<String>,
    /// "off", "on" or "default".
    pub thinking: String,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub max_steps: Option<u32>,
    /// The model's context in tokens, when known: results and history are trimmed to fit it.
    #[serde(default)]
    pub context_tokens: Option<u64>,
    /// The chat this run belongs to: its MCP servers stay running between messages (and keep
    /// their state, such as an open browser) until the chat is idle for `POOL_IDLE`.
    #[serde(default)]
    pub chat_id: Option<String>,
    /// With many tools, send only the ones a step needs. Absent: on.
    #[serde(default)]
    pub loadout: Option<bool>,
    /// Skills the model may load by name during the run.
    #[serde(default)]
    pub skills: Vec<anvil_core::tools::loadout::SkillOffer>,
}

/// MCP servers kept running per chat between messages.
struct Pooled {
    /// The launch specs they were started from: other servers or settings start fresh ones.
    key: String,
    sessions: Sessions,
    bound: Vec<(String, catalog::Risk, catalog::Network, Vec<String>, Vec<mcp::McpTool>)>,
    last_used: std::time::Instant,
}

/// How long a chat's servers stay up without a message.
const POOL_IDLE: Duration = Duration::from_secs(600);

fn pool() -> &'static Mutex<HashMap<String, Pooled>> {
    static POOL: OnceLock<Mutex<HashMap<String, Pooled>>> = OnceLock::new();
    POOL.get_or_init(|| {
        // Close servers of chats left idle, once a minute.
        tauri::async_runtime::spawn(async {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                let idle: Vec<Pooled> = {
                    let mut p = pool().lock().unwrap_or_else(|e| e.into_inner());
                    let ids: Vec<String> = p.iter().filter(|(_, e)| e.last_used.elapsed() >= POOL_IDLE).map(|(k, _)| k.clone()).collect();
                    ids.iter().filter_map(|k| p.remove(k)).collect()
                };
                for e in idle {
                    e.sessions.close_all().await;
                }
            }
        });
        Mutex::new(HashMap::new())
    })
}

/// Stop every pooled MCP server (on exit, or when tools.json changes).
pub async fn close_pooled() {
    let all: Vec<Pooled> = pool().lock().unwrap_or_else(|e| e.into_inner()).drain().map(|(_, v)| v).collect();
    for e in all {
        e.sessions.close_all().await;
    }
}

#[derive(Serialize, Clone)]
struct ToolsEvent {
    job: u64,
    /// A step of the loop, or None for a status line.
    event: Option<LoopEvent>,
    status: Option<String>,
}

#[derive(Serialize, Clone)]
struct ToolsDone {
    job: u64,
    ok: bool,
    message: String,
    outcome: Option<LoopOutcome>,
}

struct UiApprover {
    job: u64,
    app: AppHandle,
}

impl Approver for UiApprover {
    fn approve(&self, call: &CallView) -> impl std::future::Future<Output = bool> + Send {
        let (tx, rx) = oneshot::channel();
        runs().approvals.lock().unwrap_or_else(|e| e.into_inner()).insert((self.job, call.id.clone()), tx);
        let _ = self.app.emit("tools://event", ToolsEvent { job: self.job, event: None, status: Some(format!("Waiting for your approval: {}", call.tool)) });
        async move { matches!(tokio::time::timeout(Duration::from_secs(600), rx).await, Ok(Ok(true))) }
    }
}

/// Answer a call that is waiting for approval.
#[tauri::command]
pub fn agent_approve(job: u64, call_id: String, allow: bool) -> bool {
    match runs().approvals.lock().unwrap_or_else(|e| e.into_inner()).remove(&(job, call_id)) {
        Some(tx) => tx.send(allow).is_ok(),
        None => false,
    }
}

/// Stop a loop: pending approvals are denied and no further step starts.
#[tauri::command]
pub fn agent_cancel(job: u64) -> bool {
    let r = runs();
    let found = r.cancels.lock().unwrap_or_else(|e| e.into_inner()).get(&job).map(|f| f.store(true, Ordering::Relaxed)).is_some();
    r.approvals.lock().unwrap_or_else(|e| e.into_inner()).retain(|(j, _), _| *j != job);
    found
}

/// Run the tool loop. Returns the run id at once; progress arrives as `tools://event`, the end
/// as `tools://done` with the whole conversation.
#[tauri::command]
pub fn agent_run(app: AppHandle, state: State<'_, AppState>, req: AgentRequest) -> Result<u64> {
    if let Some(t) = req.temperature {
        if !(0.0..=2.0).contains(&t) {
            return Err(Error::Invalid("temperature must be between 0 and 2".into()));
        }
    }
    let cfg = load_config(&state)?;
    if let Some(revision) = &req.tools_revision {
        cfg.require_current(revision)?;
    }
    let catalog = catalog::bundled();
    let mut specs = vec![];
    // Servers not in the catalog: their tools' read-only hints are not trusted (15-7).
    let custom: Vec<String> = req.servers.iter().filter(|id| !catalog.servers.iter().any(|e| &e.id == *id)).cloned().collect();
    // Tool results go to the model's endpoint: off this PC, every call waits for approval.
    let remote = agent::remote_model(&req.base_url, &req.model, req.remote_model);
    for id in &req.servers {
        let setting = cfg.get(id).filter(|s| s.enabled).ok_or_else(|| Error::Invalid(format!("{id} is not enabled on the Tools page")))?;
        specs.push(config::launch_spec(setting, &catalog)?);
    }
    // The endpoint's stored API key (Engines page), never sent from the UI.
    let api_key = crate::engine_extras::key_for(&state, &req.base_url);
    let r = runs();
    let job = r.next.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));
    r.cancels.lock().unwrap_or_else(|e| e.into_inner()).insert(job, cancel.clone());
    // Without `reasoning_effort: none`: it stopped LM Studio models calling tools.
    let mut overrides = anvil_core::chat::thinking_overrides(&req.thinking, true);
    if let (Some(t), Some(o)) = (req.temperature, overrides.as_object_mut()) {
        o.insert("temperature".into(), serde_json::json!(t));
    }
    tauri::async_runtime::spawn(async move {
        let status = |text: String| {
            let _ = app.emit("tools://event", ToolsEvent { job, event: None, status: Some(text) });
        };
        let key = serde_json::to_string(&specs).unwrap_or_default();
        let chat_id = req.chat_id.clone();
        let result: Result<(LoopOutcome, Option<Pooled>)> = async {
            // The chat's servers from its last message, when they were started the same way.
            let reused = chat_id.as_ref().and_then(|id| pool().lock().unwrap_or_else(|e| e.into_inner()).remove(id));
            let (sessions, bound) = match reused {
                Some(p) if p.key == key => (p.sessions, p.bound),
                other => {
                    if let Some(old) = other {
                        old.sessions.close_all().await;
                    }
                    let mut sessions = Sessions::default();
                    let mut bound = vec![];
                    for spec in &specs {
                        if cancel.load(Ordering::Relaxed) {
                            sessions.close_all().await;
                            return Err(Error::Other("Tool run stopped.".into()));
                        }
                        status(format!("Starting {}: {}", spec.name, spec.display_line()));
                        let started = match McpSession::spawn(spec, Duration::from_secs(120)).await {
                            Ok(s) => s.list_tools().await.map(|t| (s, t)),
                            Err(e) => Err(e),
                        };
                        match started {
                            Ok((session, tools)) => {
                                bound.push((spec.id.clone(), spec.risk, spec.network, spec.auto_approve.clone(), tools));
                                sessions.by_id.insert(spec.id.clone(), session);
                            }
                            Err(e) => {
                                sessions.close_all().await;
                                return Err(e);
                            }
                        }
                    }
                    (sessions, bound)
                }
            };
            let mut bindings = agent::bind(&bound);
            for b in bindings.iter_mut() {
                b.trust_hints = !custom.contains(&b.server);
            }
            // Tool descriptions take context too; say how much, and when they crowd out the chat.
            let use_loadout = req.loadout.unwrap_or(true);
            let starts_with_loadout = use_loadout && anvil_core::tools::loadout::worth_it(&bindings, req.context_tokens);
            let first = agent::loadout_preview(&bindings, &req.messages, starts_with_loadout, &req.skills);
            let tool_tokens = first.sent_tokens;
            let mut line = format!("{} tools ready (about {} tokens of tool descriptions)", bindings.len(), tool_tokens);
            if first.sent_tokens < first.full_tokens {
                line = format!("{} tools ready: {} sent in full, the rest on request (about {} tokens of descriptions instead of {})", bindings.len(), first.tools_in_full, first.sent_tokens, first.full_tokens);
            }
            if let Some(ctx) = req.context_tokens.filter(|c| tool_tokens + u64::from(req.max_tokens.unwrap_or(4096)) > c / 2) {
                line.push_str(&format!(". They fill much of the {ctx}-token context; turn off servers this chat does not need"));
            }
            if remote {
                line.push_str(". The model may receive results off this PC. Every MCP call waits for your Allow");
            }
            status(line);
            let backend = OpenAiBackend::new(&req.base_url, &req.model, api_key.clone(), overrides, req.max_tokens.unwrap_or(4096))?;
            let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(300) };
            let approver = UiApprover { job, app: app.clone() };
            let opts = LoopOptions {
                max_steps: req.max_steps.unwrap_or(8).clamp(1, 30),
                approve_all: remote || req.confirm_all,
                context_tokens: req.context_tokens.filter(|c| *c > 0),
                reply_tokens: u64::from(req.max_tokens.unwrap_or(4096)),
                loadout: use_loadout,
                skills: req.skills.clone(),
                ..Default::default()
            };
            let app2 = app.clone();
            let out = agent::run_loop(&backend, &runner, &approver, &bindings, req.messages, &opts, &cancel, move |e| {
                let _ = app2.emit("tools://event", ToolsEvent { job, event: Some(e), status: None });
            })
            .await;
            drop(runner);
            match (out, chat_id.is_some()) {
                (Ok(o), true) => Ok((o, Some(Pooled { key: key.clone(), sessions, bound, last_used: std::time::Instant::now() }))),
                (out, _) => {
                    sessions.close_all().await;
                    out.map(|o| (o, None))
                }
            }
        }
        .await;
        let result = match result {
            Ok((outcome, pooled)) => {
                if let (Some(p), Some(id)) = (pooled, chat_id.clone()) {
                    let replaced = pool().lock().unwrap_or_else(|e| e.into_inner()).insert(id, p);
                    if let Some(old) = replaced {
                        old.sessions.close_all().await;
                    }
                }
                Ok(outcome)
            }
            Err(e) => Err(e),
        };
        r.cancels.lock().unwrap_or_else(|e| e.into_inner()).remove(&job);
        r.approvals.lock().unwrap_or_else(|e| e.into_inner()).retain(|(j, _), _| *j != job);
        let done = match result {
            Ok(outcome) => ToolsDone { job, ok: true, message: "done".into(), outcome: Some(outcome) },
            Err(e) => {
                let msg = e.to_string();
                let msg = api_key.as_deref().map(|k| anvil_core::secrets::redact(&msg, k)).unwrap_or(msg);
                ToolsDone { job, ok: false, message: msg, outcome: None }
            }
        };
        let _ = app.emit("tools://done", done);
    });
    Ok(job)
}
