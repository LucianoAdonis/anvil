//! Anvil as an MCP server over stdio (`anvil mcp`, or the desktop program started with `mcp`),
//! so Claude Code, LM Studio or any other MCP client can read this PC's engines, models and
//! results and start a benchmark.
//!
//! The client may be a cloud model, so answers carry no folder paths, commands, environment
//! variables or keys. Nothing here downloads, deletes, shares, changes a setting or starts an
//! engine. The one action is a benchmark of a model that an engine on this PC already lists.

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::watch;

use super::agent::is_loopback_url;
use crate::bench::modes::{self, TypedRequest};
use crate::bench::report;
use crate::bench::runner::{Progress, public_model_id};
use crate::engines::{EngineModel, EngineStatus, detect, is_cloud_tag, runstate::same_endpoint};
use crate::library::scan;
use crate::store::Store;
use crate::{Error, Result, hardware};

const RUN_TYPES: [&str; 7] = ["suite", "quality", "tool-check", "code-check", "multi-agent", "thinking-pair", "parallel-sweep"];
/// Longest `benchmark_status` waits: under the one-minute limit many clients put on a call.
const MAX_WAIT_S: u64 = 45;
/// How long a disconnect waits for a stopped run to save what finished.
const CLOSE_WAIT: Duration = Duration::from_secs(20);

const INSTRUCTIONS: &str = "Anvil manages local LLM engines and benchmarks them on this PC. Start with list_engines to see which engines are running and which models they serve. start_benchmark returns at once: follow it with benchmark_status, then read the result with get_result. Runs use the GPU for minutes, so start one only when the user asked for a benchmark, and check find_busy_programs first. Compare speeds only between runs with the same thinking state.";

#[derive(Clone, Copy, PartialEq, Debug)]
enum JobState {
    Running,
    Finished,
    Stopped,
    Failed,
}

struct Job {
    id: u64,
    run_type: String,
    model: String,
    state: JobState,
    progress: String,
    results: Vec<String>,
    error: Option<String>,
    cancel: Arc<AtomicBool>,
    done: watch::Receiver<bool>,
}

impl Job {
    fn view(&self) -> Value {
        json!({
            "job": self.id, "run_type": self.run_type, "model": self.model,
            "state": format!("{:?}", self.state).to_lowercase(),
            "progress": self.progress, "result_ids": self.results, "error": self.error,
        })
    }
}

/// The server's state: where Anvil's files are, and the last benchmark it started.
#[derive(Clone)]
pub struct AnvilServer {
    root: PathBuf,
    read_only: bool,
    job: Arc<Mutex<Option<Job>>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoArgs {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListResults {
    model: Option<String>,
    run_type: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GetResult {
    id: String,
    compare_to: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartBenchmark {
    run_type: String,
    engine_url: String,
    model: String,
    thinking: Option<String>,
    suite: Option<String>,
    passes: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    wait_seconds: Option<u64>,
}

fn args<T: DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|e| Error::Invalid(format!("arguments: {e}")))
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn tool(name: &'static str, title: &str, description: &'static str, properties: Value, required: &[&str], annotations: ToolAnnotations) -> Tool {
    let schema = json!({"type": "object", "properties": properties, "required": required, "additionalProperties": false});
    let Value::Object(schema) = schema else { unreachable!("a JSON object literal") };
    let mut t = Tool::new(Cow::Borrowed(name), Cow::Borrowed(description), Arc::new(schema));
    t.title = Some(title.to_string());
    t.annotations = Some(annotations);
    t
}

/// The tools offered; `read_only` leaves out the ones that start or stop a benchmark.
fn tools(read_only: bool) -> Vec<Tool> {
    let read = || ToolAnnotations::new().read_only(true).open_world(false);
    let act = || ToolAnnotations::new().read_only(false).destructive(false).open_world(false);
    let none = json!({});
    let mut out = vec![
        tool("get_hardware", "Hardware", "This PC's system, processor, memory and graphics cards, with the memory free now.", none.clone(), &[], read()),
        tool("list_engines", "Running engines", "Engines answering on this PC now, with their address, version and models. `loaded` models are in memory.", none.clone(), &[], read()),
        tool("list_models", "Model files", "GGUF model files on this PC: name, repository and size.", none.clone(), &[], read()),
        tool("list_profiles", "Profiles", "Saved engine settings: engine, model, context, parallel slots and thinking.", none.clone(), &[], read()),
        tool("find_busy_programs", "Busy programs", "Programs running now that would skew a benchmark.", none.clone(), &[], read()),
        tool(
            "list_results",
            "Benchmark results",
            "Saved benchmark results, newest first, with the main number of each run type.",
            json!({
                "model": {"type": "string", "description": "Only models whose name contains this"},
                "run_type": {"type": "string", "enum": RUN_TYPES},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "description": "Default 20"}
            }),
            &[],
            read(),
        ),
        tool(
            "get_result",
            "One result",
            "The full report of one saved result as Markdown, or a comparison of two.",
            json!({
                "id": {"type": "string", "description": "A result id from list_results"},
                "compare_to": {"type": "string", "description": "A second result id"}
            }),
            &["id"],
            read(),
        ),
    ];
    if !read_only {
        out.extend([
            tool(
                "start_benchmark",
                "Start a benchmark",
                "Benchmark a model that a running engine on this PC lists. Returns at once; the run takes minutes (a code-check can take over an hour on a slow model), uses the GPU and saves its result. An engine may load the model first. One run at a time.",
                json!({
                    "run_type": {"type": "string", "enum": RUN_TYPES, "description": "suite: speed. quality: graded questions. tool-check: does it call tools. code-check: can it fix small JavaScript projects. multi-agent and parallel-sweep: several requests at once. thinking-pair: thinking off against on."},
                    "engine_url": {"type": "string", "description": "The engine's address from list_engines"},
                    "model": {"type": "string", "description": "A model id from list_engines"},
                    "thinking": {"type": "string", "enum": ["off", "on", "default"], "description": "Default off"},
                    "suite": {"type": "string", "enum": ["quick", "standard", "deep"], "description": "For run_type suite"},
                    "passes": {"type": "integer", "minimum": 1, "maximum": 5, "description": "For code-check: times to run every task. Default 1"}
                }),
                &["run_type", "engine_url", "model"],
                act(),
            ),
            tool(
                "benchmark_status",
                "Benchmark status",
                "Progress of the benchmark started here, and its result ids when it finished.",
                json!({"wait_seconds": {"type": "integer", "minimum": 0, "maximum": MAX_WAIT_S, "description": "Wait up to this long for it to finish before answering. Default 0"}}),
                &[],
                read(),
            ),
            tool("stop_benchmark", "Stop the benchmark", "Stop the benchmark started here. What finished is saved.", none, &[], act()),
        ]);
    }
    out
}

/// One line about where a run is, or `None` when the event says nothing new.
fn progress_line(p: &Progress) -> Option<String> {
    Some(match p {
        Progress::Warmup => "warm-up".into(),
        Progress::Scenario { index, total, id } => format!("scenario {}/{total}: {id}", index + 1),
        Progress::Request { scenario, done, total, .. } => format!("{scenario}: request {done}/{total}"),
        Progress::Phase { label, .. } => label.clone(),
        Progress::Quality { done, total, .. } => format!("question {done}/{total}"),
        Progress::ToolCheck { done, total, .. } => format!("tool task {done}/{total}"),
        Progress::CodeCheck { done, total, title, solved, .. } => format!("code task {done}/{total}: {title} {}", if *solved { "solved" } else { "not solved" }),
        Progress::AgentTurn { agents, agent, turn, turns, .. } => format!("{agents} agents: agent {agent}, turn {turn}/{turns}"),
        Progress::Finished | Progress::Gpu { .. } | Progress::Probe { .. } => return None,
    })
}

/// The engine and model a benchmark may use: on this PC, listed by an engine that answers now,
/// a chat model, and not one served from the cloud.
fn pick<'a>(found: &'a [EngineStatus], url: &str, model: &str) -> Result<(&'a EngineStatus, &'a EngineModel)> {
    let url = crate::engines::magnitude::api_base(url);
    let engine = found
        .iter()
        .find(|e| same_endpoint(&e.base_url, &url) && is_loopback_url(&e.base_url))
        .ok_or_else(|| Error::Invalid(format!("no engine on this PC answers at {url}; list_engines shows the ones that do")))?;
    let m = engine
        .models
        .iter()
        .find(|m| m.id == model)
        .or_else(|| engine.models.iter().find(|m| public_model_id(&m.id) == model))
        .ok_or_else(|| Error::Invalid(format!("that engine does not list {model}; list_engines shows its models")))?;
    if m.embedding {
        return Err(Error::Invalid(format!("{model} is an embedding model, not a chat model")));
    }
    if m.remote || is_cloud_tag(&m.id) {
        return Err(Error::Invalid(format!("{model} runs on someone else's servers; only models on this PC can be benchmarked here")));
    }
    Ok((engine, m))
}

async fn detect_hardware() -> Result<hardware::HardwareInfo> {
    tokio::task::spawn_blocking(hardware::detect).await.map_err(|e| Error::Other(e.to_string()))
}

impl AnvilServer {
    pub fn new(root: PathBuf, read_only: bool) -> Self {
        Self { root, read_only, job: Arc::default() }
    }

    fn store(&self) -> Result<Store> {
        Store::open(self.root.clone())
    }

    async fn engines(&self) -> Result<Vec<EngineStatus>> {
        Ok(detect::detect_local(&self.store()?.settings()?.ports, None).await)
    }

    async fn call(&self, name: &str, a: Value) -> Result<String> {
        if !tools(self.read_only).iter().any(|t| t.name == name) {
            return Err(Error::Invalid(format!("no tool named {name}")));
        }
        let out = match name {
            "get_hardware" => {
                args::<NoArgs>(a)?;
                let h = detect_hardware().await?;
                json!({
                    "os": h.os, "os_version": h.os_version, "cpu": h.cpu_brand, "cores": h.cpu_cores, "threads": h.cpu_threads,
                    "ram_total_bytes": h.ram_total_bytes, "ram_available_bytes": h.ram_available_bytes,
                    "gpus": h.gpus.iter().map(|g| json!({"name": g.name, "vram_total_mib": g.vram_total_mb, "vram_used_mib": g.vram_used_mb, "driver": g.driver})).collect::<Vec<_>>(),
                })
            }
            "list_engines" => {
                args::<NoArgs>(a)?;
                let found = self.engines().await?;
                json!({"engines": found.iter().map(|e| json!({
                    "engine": e.kind, "name": e.kind.display_name(), "url": e.base_url, "version": e.version, "note": e.note,
                    "models": e.models.iter().filter(|m| !m.embedding).map(|m| json!({
                        "id": public_model_id(&m.id), "loaded": m.loaded, "context": m.context_length, "quantization": m.quantization,
                        "on_this_pc": !m.remote && !is_cloud_tag(&m.id),
                    })).collect::<Vec<_>>(),
                })).collect::<Vec<_>>()})
            }
            "list_models" => {
                args::<NoArgs>(a)?;
                let store = self.store()?;
                let mut dirs = scan::default_model_dirs(&store.models_dir());
                dirs.extend(store.settings()?.model_dirs.iter().map(PathBuf::from));
                dirs.sort();
                dirs.dedup();
                let mut files = tokio::task::spawn_blocking(move || dirs.iter().flat_map(|d| scan::scan_dir(d)).collect::<Vec<_>>()).await.map_err(|e| Error::Other(e.to_string()))?;
                files.retain(|f| !f.mmproj && !f.extra_shard);
                files.sort_by(|a, b| a.path.cmp(&b.path));
                files.dedup_by(|a, b| a.path == b.path);
                json!({"models": files.iter().map(|f| json!({"file": f.file_name, "repo": f.repo, "size_bytes": f.model_size, "complete": f.shards >= f.shards_expected})).collect::<Vec<_>>()})
            }
            "list_profiles" => {
                args::<NoArgs>(a)?;
                json!({"profiles": self.store()?.profiles()?.iter().map(|p| json!({
                    "name": p.name, "engine": p.engine, "model": public_model_id(&p.model), "context": p.context, "parallel": p.parallel, "thinking": p.thinking,
                })).collect::<Vec<_>>()})
            }
            "find_busy_programs" => {
                args::<NoArgs>(a)?;
                let r = tokio::task::spawn_blocking(|| crate::preflight::check(&[])).await.map_err(|e| Error::Other(e.to_string()))?;
                json!({"summary": r.summary, "programs": r.findings.iter().map(|f| json!({
                    "name": f.name, "impact": f.impact, "reason": f.reason, "cpu_percent": f.cpu_pct, "ram_bytes": f.ram_bytes, "vram_bytes": f.vram_bytes,
                })).collect::<Vec<_>>()})
            }
            "list_results" => {
                let q: ListResults = args(a)?;
                let mut all = self.store()?.results()?;
                all.sort_by(|a, b| b.created_at.cmp(&a.created_at));
                let wanted = q.model.map(|m| m.to_lowercase());
                all.retain(|r| wanted.as_ref().is_none_or(|m| r.model.to_lowercase().contains(m)) && q.run_type.as_ref().is_none_or(|t| r.run_type == *t));
                let total = all.len();
                all.truncate(q.limit.unwrap_or(20).clamp(1, 100));
                json!({"total": total, "results": all.iter().map(|r| json!({
                    "id": r.id, "created_at": r.created_at, "engine": r.engine, "engine_version": r.engine_version, "model": r.model,
                    "run_type": r.run_type, "suite": r.suite, "thinking": r.effective_thinking(), "validity": r.validity,
                    "chat_decode_tps": r.scenarios.iter().find(|s| s.id == "chat").map(|s| s.decode_tps.median),
                    "quality_accuracy": r.quality.as_ref().map(|q| q.accuracy),
                    "code_tasks": r.code_check.as_ref().map(|c| json!({"solved": c.solved, "of": c.tasks})),
                })).collect::<Vec<_>>()})
            }
            "get_result" => {
                let q: GetResult = args(a)?;
                let all = self.store()?.results()?;
                let find = |id: &str| all.iter().find(|r| r.id == id).ok_or_else(|| Error::Invalid(format!("no result {id}; list_results shows the ids")));
                return Ok(match &q.compare_to {
                    Some(b) => report::compare_markdown(find(&q.id)?, find(b)?),
                    None => report::to_markdown(find(&q.id)?),
                });
            }
            "start_benchmark" => self.start(args(a)?).await?,
            "benchmark_status" => self.status(args::<Status>(a)?.wait_seconds.unwrap_or(0)).await?,
            "stop_benchmark" => {
                args::<NoArgs>(a)?;
                self.stop().await?
            }
            other => return Err(Error::Invalid(format!("no tool named {other}"))),
        };
        Ok(serde_json::to_string_pretty(&out)?)
    }

    async fn start(&self, q: StartBenchmark) -> Result<Value> {
        if !RUN_TYPES.contains(&q.run_type.as_str()) {
            return Err(Error::Invalid(format!("unknown run type {}: use one of {}", q.run_type, RUN_TYPES.join(", "))));
        }
        let thinking = q.thinking.unwrap_or_else(|| "off".into());
        if !["off", "on", "default"].contains(&thinking.as_str()) {
            return Err(Error::Invalid(format!("thinking is off, on or default, not {thinking}")));
        }
        if q.passes.is_some_and(|p| !(1..=5).contains(&p)) {
            return Err(Error::Invalid("passes is 1 to 5".into()));
        }
        if q.suite.as_deref().is_some_and(|s| crate::bench::suite::suite(s).is_none()) {
            return Err(Error::Invalid("unknown suite: use quick, standard or deep".into()));
        }
        let found = self.engines().await?;
        let (engine, model) = pick(&found, &q.engine_url, &q.model)?;
        let store = self.store()?;
        let hw = detect_hardware().await.ok().map(|h| h.summary());
        let req = TypedRequest {
            run_type: q.run_type.clone(),
            base_url: engine.base_url.clone(),
            model: model.id.clone(),
            api_key: None,
            engine: engine.kind,
            engine_version: engine.version.clone(),
            profile: None,
            thinking: Some(thinking),
            suite: q.suite,
            levels: None,
            agent_turns: None,
            passes: q.passes,
            spend: Default::default(),
            label: None,
            gpu_sampling: Some(true),
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let (finished, done) = watch::channel(false);
        let view = {
            // Checked and filled under one lock, so two calls at once cannot both start.
            let mut slot = lock(&self.job);
            if let Some(j) = slot.as_ref().filter(|j| j.state == JobState::Running) {
                return Err(Error::Invalid(format!("benchmark {} is still running; wait for it or call stop_benchmark", j.id)));
            }
            let job = Job {
                id: slot.as_ref().map_or(1, |j| j.id + 1),
                run_type: q.run_type,
                model: public_model_id(&model.id),
                state: JobState::Running,
                progress: "starting".into(),
                results: vec![],
                error: None,
                cancel: cancel.clone(),
                done,
            };
            let view = job.view();
            *slot = Some(job);
            view
        };
        let slot = self.job.clone();
        tokio::spawn(async move {
            let live = slot.clone();
            let on_progress: Arc<dyn Fn(Progress) + Send + Sync> = Arc::new(move |p| {
                if let (Some(line), Some(j)) = (progress_line(&p), lock(&live).as_mut()) {
                    j.progress = line;
                }
            });
            // A task of its own, so a panic in a run ends as a failed job and not as one that
            // looks like it is running forever.
            let run = tokio::spawn(modes::run_typed(req, hw, cancel.clone(), on_progress)).await;
            let outcome = run.unwrap_or_else(|e| Err(Error::Other(format!("the run crashed: {e}"))));
            let saved = outcome.and_then(|rs| {
                rs.iter()
                    .map(|r| store.save_result(r).map(|_| r.id.clone()))
                    .collect::<Result<Vec<_>>>()
            });
            if let Some(j) = lock(&slot).as_mut() {
                let stopped = cancel.load(Ordering::Relaxed);
                match saved {
                    Ok(ids) => {
                        j.results = ids;
                        j.state = if stopped { JobState::Stopped } else { JobState::Finished };
                    }
                    Err(e) => {
                        j.error = Some(e.to_string());
                        j.state = if stopped { JobState::Stopped } else { JobState::Failed };
                    }
                }
            }
            let _ = finished.send(true);
        });
        Ok(view)
    }

    async fn status(&self, wait_s: u64) -> Result<Value> {
        let done = lock(&self.job).as_ref().map(|j| j.done.clone());
        let Some(mut done) = done else { return Ok(json!({"state": "none", "progress": "no benchmark was started here"})) };
        if wait_s > 0 {
            let _ = tokio::time::timeout(Duration::from_secs(wait_s.min(MAX_WAIT_S)), done.wait_for(|d| *d)).await;
        }
        Ok(lock(&self.job).as_ref().map(Job::view).unwrap_or(Value::Null))
    }

    async fn stop(&self) -> Result<Value> {
        match lock(&self.job).as_ref().filter(|j| j.state == JobState::Running) {
            Some(j) => j.cancel.store(true, Ordering::Relaxed),
            None => return Err(Error::Invalid("no benchmark is running here".into())),
        }
        self.status(5).await
    }

    /// The client went away: stop a running benchmark and give it a moment to save.
    async fn close(&self) {
        let done = lock(&self.job).as_ref().filter(|j| j.state == JobState::Running).map(|j| {
            j.cancel.store(true, Ordering::Relaxed);
            j.done.clone()
        });
        if let Some(mut done) = done {
            let _ = tokio::time::timeout(CLOSE_WAIT, done.wait_for(|d| *d)).await;
        }
    }
}

impl ServerHandler for AnvilServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("anvil", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> std::result::Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools(self.read_only)))
    }

    async fn call_tool(&self, request: CallToolRequestParams, _: RequestContext<RoleServer>) -> std::result::Result<CallToolResponse, ErrorData> {
        let a = Value::Object(request.arguments.unwrap_or_default());
        Ok(match self.call(&request.name, a).await {
            Ok(text) => CallToolResult::success(vec![ContentBlock::text(text)]),
            // As a tool error, so the model reads why and can correct the call.
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e.to_string())]),
        }
        .into())
    }
}

/// Serve on stdin and stdout until the client disconnects. Nothing else may print to stdout.
pub async fn serve_stdio(root: PathBuf, read_only: bool) -> Result<()> {
    serve(AnvilServer::new(root, read_only), tokio::io::stdin(), tokio::io::stdout()).await
}

async fn serve<R, W>(server: AnvilServer, r: R, w: W) -> Result<()>
where
    R: tokio::io::AsyncRead + Send + Unpin + 'static,
    W: tokio::io::AsyncWrite + Send + Unpin + 'static,
{
    let running = server.clone().serve((r, w)).await.map_err(|e| Error::Other(format!("MCP: {e}")))?;
    let ended = running.waiting().await;
    server.close().await;
    ended.map(|_| ()).map_err(|e| Error::Other(format!("MCP: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::EngineKind;
    use crate::tools::mcp::McpSession;

    fn model(id: &str) -> EngineModel {
        EngineModel { id: id.into(), loaded: true, ..Default::default() }
    }

    fn engine(url: &str, models: Vec<EngineModel>) -> EngineStatus {
        EngineStatus { kind: EngineKind::LlamaCpp, base_url: url.into(), running: true, version: Some("b1".into()), models, note: None }
    }

    /// Anvil's own MCP client talking to Anvil's server.
    async fn connect(root: &std::path::Path, read_only: bool) -> (McpSession, tokio::task::JoinHandle<Result<()>>) {
        let (client, server) = tokio::io::duplex(1 << 16);
        let (r, w) = tokio::io::split(server);
        let handle = tokio::spawn(serve(AnvilServer::new(root.to_path_buf(), read_only), r, w));
        let (r, w) = tokio::io::split(client);
        (McpSession::connect(r, w).await.unwrap(), handle)
    }

    #[tokio::test]
    async fn a_client_connects_lists_the_tools_and_calls_them() {
        let home = tempfile::tempdir().unwrap();
        let (s, _h) = connect(home.path(), false).await;
        assert_eq!(s.summary.name.as_deref(), Some("anvil"));
        let listed = s.list_tools().await.unwrap();
        assert_eq!(listed.len(), 10);
        let acts: Vec<_> = listed.iter().filter(|t| t.hints.read_only != Some(true)).map(|t| t.name.as_str()).collect();
        assert_eq!(acts, ["start_benchmark", "stop_benchmark"]);
        let out = s.call_tool("list_results", json!({})).await.unwrap();
        assert!(!out.is_error);
        assert_eq!(serde_json::from_str::<Value>(&out.text).unwrap(), json!({"total": 0, "results": []}));
        // Mistakes come back as text the model can act on.
        let out = s.call_tool("get_result", json!({"id": "nope"})).await.unwrap();
        assert!(out.is_error && out.text.contains("list_results"), "{}", out.text);
        let out = s.call_tool("list_results", json!({"modle": "x"})).await.unwrap();
        assert!(out.is_error && out.text.contains("modle"), "{}", out.text);
    }

    #[tokio::test]
    async fn read_only_neither_lists_nor_runs_a_benchmark() {
        let home = tempfile::tempdir().unwrap();
        let (s, _h) = connect(home.path(), true).await;
        assert!(s.list_tools().await.unwrap().iter().all(|t| t.hints.read_only == Some(true)));
        let a = json!({"run_type": "suite", "engine_url": "http://127.0.0.1:1", "model": "m"});
        let out = s.call_tool("start_benchmark", a).await.unwrap();
        assert!(out.is_error && out.text.contains("no tool named"), "{}", out.text);
    }

    #[test]
    fn only_listed_chat_models_on_this_pc_are_benchmarked() {
        let mut cloud = model("big");
        cloud.remote = true;
        let mut embed = model("embed");
        embed.embedding = true;
        let found = [engine("http://127.0.0.1:8080", vec![model("/Users/someone/models/qwen.gguf"), cloud, embed, model("gpt-oss:120b-cloud")]), engine("http://192.168.1.5:8080", vec![model("lan")])];
        // The public name finds the model, and the engine still gets its own id.
        let (_, m) = pick(&found, "http://localhost:8080/v1", &public_model_id("/Users/someone/models/qwen.gguf")).unwrap();
        assert_eq!(m.id, "/Users/someone/models/qwen.gguf");
        for (url, name) in [
            ("http://127.0.0.1:8080", "big"),
            ("http://127.0.0.1:8080", "embed"),
            ("http://127.0.0.1:8080", "gpt-oss:120b-cloud"),
            ("http://127.0.0.1:8080", "absent"),
            ("http://192.168.1.5:8080", "lan"),
            ("https://example.com", "lan"),
        ] {
            assert!(pick(&found, url, name).is_err(), "{url} {name}");
        }
    }

    #[tokio::test]
    async fn profiles_are_listed_without_paths_or_environment() {
        let home = tempfile::tempdir().unwrap();
        let store = Store::open(home.path().to_path_buf()).unwrap();
        store.save_profile(&crate::profiles::Profile::from_toml("name='q'\nengine='llamacpp'\nmodel='/Users/someone/models/qwen.gguf'\n").unwrap()).unwrap();
        let text = AnvilServer::new(home.path().to_path_buf(), true).call("list_profiles", json!({})).await.unwrap();
        assert!(text.contains("qwen") && !text.contains("someone"), "{text}");
    }

    /// A canned engine on one of the ports in Settings, which counts as this PC's only engine.
    async fn with_engine(home: &std::path::Path, pause: Duration) -> (McpSession, String) {
        use crate::bench::testserver;
        let url = testserver::serve_paths(move |path, _| {
            if path.contains("chat/completions") {
                std::thread::sleep(pause);
                return (200, "text/event-stream", testserver::sse("", &["Answer"], 12, 20));
            }
            if path.contains("/v1/models") {
                return (200, "application/json", json!({"object": "list", "data": [{"id": "canned", "object": "model"}]}).to_string());
            }
            (404, "application/json", "{}".into())
        });
        let store = Store::open(home.to_path_buf()).unwrap();
        let mut settings = store.settings().unwrap();
        settings.ports = vec![url.rsplit(':').next().unwrap().parse().unwrap()];
        store.save_settings(&settings).unwrap();
        (connect(home, false).await.0, url)
    }

    async fn ask(s: &McpSession, name: &str, a: Value) -> Value {
        let out = s.call_tool(name, a).await.unwrap();
        assert!(!out.is_error, "{name}: {}", out.text);
        serde_json::from_str(&out.text).unwrap()
    }

    #[tokio::test]
    async fn a_benchmark_runs_to_a_saved_result_the_client_can_read() {
        let home = tempfile::tempdir().unwrap();
        let (s, url) = with_engine(home.path(), Duration::ZERO).await;
        let started = ask(&s, "start_benchmark", json!({"run_type": "suite", "suite": "quick", "engine_url": url, "model": "canned"})).await;
        assert_eq!(started["state"], "running");
        let end = ask(&s, "benchmark_status", json!({"wait_seconds": 40})).await;
        assert_eq!(end["state"], "finished", "{end}");
        let id = end["result_ids"][0].as_str().unwrap();
        assert_eq!(ask(&s, "list_results", json!({})).await["results"][0]["id"], id);
        let report = s.call_tool("get_result", json!({"id": id})).await.unwrap();
        assert!(!report.is_error && report.text.contains("canned"), "{}", report.text);
    }

    #[tokio::test]
    async fn a_second_benchmark_waits_and_stop_ends_the_first() {
        let home = tempfile::tempdir().unwrap();
        let (s, url) = with_engine(home.path(), Duration::from_millis(300)).await;
        let run = json!({"run_type": "suite", "suite": "quick", "engine_url": url, "model": "canned"});
        ask(&s, "start_benchmark", run.clone()).await;
        let second = s.call_tool("start_benchmark", run).await.unwrap();
        assert!(second.is_error && second.text.contains("still running"), "{}", second.text);
        ask(&s, "stop_benchmark", json!({})).await;
        assert_eq!(ask(&s, "benchmark_status", json!({"wait_seconds": 40})).await["state"], "stopped");
    }
}
