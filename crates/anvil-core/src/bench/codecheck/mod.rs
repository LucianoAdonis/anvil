//! The Code check: can this model, on this engine, fix real code? Ten small JavaScript projects,
//! one at a time. The model gets the task and five tools (list, read, write and edit files, run
//! the project's tests) through the same tool loop as Chat; when it stops, hidden tests it never
//! saw decide. The projects live in memory and their code runs only in the sandbox
//! (`sandbox`), so nothing the model writes can touch a file, a process or the network.
//!
//! The result is what a user can act on: tasks solved, time per task, and, when the GPU reports
//! power, energy per solved task. Anvil's own check, not a published benchmark.

pub mod sandbox;
pub mod tasks;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::cost::{Meter, Price, Spend, TokenUsage};
use super::runner::{self, Progress, RunConfig, RunOptions};
use super::{thinking, BenchResult, Validity};
use crate::tools::agent::{self, Approver, CallView, ChatBackend, LoopEvent, LoopOptions, OpenAiBackend, StopReason, ToolBinding, ToolRunner};
use crate::tools::catalog::{Network, Risk};
use crate::tools::mcp::{McpTool, ToolHints, ToolOutput};
use crate::{Error, Result};
use sandbox::{Files, TestReport};
use tasks::{is_test_file, Task, HIDDEN};

pub const CODECHECK_VERSION: &str = "anvil-codecheck/1";
pub const DISCLAIMER: &str = "Anvil's own code check: ten small JavaScript projects graded by hidden tests. Not a published benchmark.";
pub const SYSTEM: &str = "You are a careful programmer working on a small JavaScript project (CommonJS modules, no packages, no network). Use the tools to read the files, make the change and run the tests. The visible tests do not cover everything that is asked for, so check the task's rules yourself. You cannot change the tests that are there, but you can add your own files named test/<name>.test.js (with test, assert.equal, assert.deepEqual and assert.throws); run_tests is the only way to run code. When the work is done, answer with one short sentence.";
pub const MAX_STEPS: u32 = 30;
/// A task that takes longer counts as not solved.
pub const TASK_LIMIT: Duration = Duration::from_secs(600);
/// Below this much context per request the longer tasks do not fit.
pub const CONTEXT_WANTED: u64 = 16_384;
pub const MAX_PASSES: u32 = 5;
const MAX_FILE: usize = 200_000;
const MAX_FILES: usize = 60;

/// Reply size per step: room for a whole file, and for thinking when it is on.
pub fn max_tokens_for(thinking: &str) -> u32 {
    if thinking == "off" { 4096 } else { 16_384 }
}

/// Run the tests the model can see.
pub fn visible_tests(files: &Files) -> Result<TestReport> {
    let tests = files.keys().filter(|p| is_test_file(p)).cloned().collect();
    sandbox::run_tests(files.clone(), tests, sandbox::TIME_LIMIT)
}

/// Run the hidden tests on the model's sources.
pub fn grade(task: &Task, files: &Files) -> Result<TestReport> {
    let mut f: Files = files.iter().filter(|(p, _)| !is_test_file(p)).map(|(p, s)| (p.clone(), s.clone())).collect();
    f.insert(HIDDEN.into(), task.hidden.clone());
    sandbox::run_tests(f, vec![HIDDEN.into()], sandbox::TIME_LIMIT)
}

pub fn project_tools() -> Vec<McpTool> {
    let s = |d: &str| json!({"type": "string", "description": d});
    let tool = |name: &str, d: &str, properties: Value, required: &[&str], read: bool| McpTool {
        name: name.into(),
        title: None,
        description: Some(d.into()),
        input_schema: json!({"type": "object", "properties": properties, "required": required}),
        hints: ToolHints { read_only: Some(read), destructive: Some(false), idempotent: Some(read), open_world: Some(false) },
    };
    let path = || s("File path in the project, for example src/index.js");
    vec![
        tool("list_files", "List the project's files.", json!({}), &[], true),
        tool("read_file", "Read a file.", json!({"path": path()}), &["path"], true),
        tool("write_file", "Create a file, or replace the whole content of one.", json!({"path": path(), "content": s("The full new content")}), &["path", "content"], false),
        tool("edit_file", "Replace one piece of text in a file. old_text must appear exactly once.", json!({"path": path(), "old_text": s("Text to replace, exactly as in the file"), "new_text": s("Text to put there")}), &["path", "old_text", "new_text"], false),
        tool("run_tests", "Run every test file in test/. There is no other way to run code.", json!({}), &[], true),
    ]
}

fn bindings() -> Vec<ToolBinding> {
    // Only ever touches the in-memory project and the sandbox, so it is a local read to the
    // loop's rules: nothing here can need the user's approval.
    agent::bind(&[("project".into(), Risk::Read, Network::Local, project_tools().into_iter().map(|t| t.name).collect(), project_tools())])
}

/// `./src/a.js`, `/src/a.js` and `src\a.js` are all `src/a.js`; anything that climbs out is refused.
fn clean_path(raw: &str) -> std::result::Result<String, String> {
    let p = raw.trim().replace('\\', "/");
    let parts: Vec<&str> = p.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    if parts.is_empty() || parts.contains(&"..") {
        return Err(format!("{raw:?} is not a path in the project"));
    }
    Ok(parts.join("/"))
}

/// The files as they are now, and the test files that came with the task (they cannot change).
struct Project {
    now: Mutex<Files>,
    locked: Vec<String>,
}

impl Project {
    fn new(files: &Files) -> Self {
        Project { now: Mutex::new(files.clone()), locked: files.keys().filter(|p| is_test_file(p)).cloned().collect() }
    }

    fn files(&self) -> Files {
        self.now.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn call(&self, tool: &str, args: &Value) -> std::result::Result<String, String> {
        let text = |k: &str| args[k].as_str().ok_or_else(|| format!("{tool} needs \"{k}\" as a text"));
        if tool == "run_tests" {
            return visible_tests(&self.files()).map(|r| r.text()).map_err(|e| e.to_string());
        }
        let mut files = self.now.lock().unwrap_or_else(|e| e.into_inner());
        if tool == "list_files" {
            return Ok(files.keys().cloned().collect::<Vec<_>>().join("\n"));
        }
        let path = clean_path(text("path")?)?;
        let missing = || format!("there is no file {path}; list_files shows what is there");
        if tool == "read_file" {
            return files.get(&path).cloned().ok_or_else(missing);
        }
        if self.locked.contains(&path) {
            return Err(format!("{path} cannot be changed; put your own tests in a new file in test/"));
        }
        let content = match tool {
            "write_file" => text("content")?.to_string(),
            "edit_file" => {
                let (old, new) = (text("old_text")?, text("new_text")?);
                let current = files.get(&path).ok_or_else(missing)?;
                match if old.is_empty() { 0 } else { current.matches(old).count() } {
                    1 => current.replacen(old, new, 1),
                    0 => return Err(format!("old_text was not found in {path}; read the file and copy the text exactly")),
                    n => return Err(format!("old_text appears {n} times in {path}; include more of the lines around it")),
                }
            }
            _ => return Err(format!("unknown tool {tool}")),
        };
        if content.len() > MAX_FILE || (!files.contains_key(&path) && files.len() >= MAX_FILES) {
            return Err("the project is too large".into());
        }
        files.insert(path.clone(), content);
        Ok(format!("Saved {path}."))
    }
}

impl ToolRunner for Project {
    fn run(&self, _server: &str, tool: &str, arguments: Value) -> impl std::future::Future<Output = Result<ToolOutput>> + Send {
        let r = self.call(tool, &arguments);
        async move {
            let (is_error, text) = match r {
                Ok(t) => (false, t),
                Err(e) => (true, e),
            };
            Ok(ToolOutput { is_error, text, content: json!([]), structured: None })
        }
    }
}

struct Yes;
impl Approver for Yes {
    async fn approve(&self, _call: &CallView) -> bool {
        true
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CodeCheckItem {
    pub task: String,
    pub title: String,
    pub kind: String,
    /// 1 for the first time through the set.
    pub pass: u32,
    pub solved: bool,
    /// Why it was not solved.
    pub problem: Option<String>,
    /// The request itself failed, so this says nothing about the model.
    #[serde(default)]
    pub request_failed: bool,
    pub hidden_passed: u32,
    pub hidden_total: u32,
    pub steps: u32,
    pub tool_calls: u32,
    /// Calls that failed: an unknown tool, arguments that are not JSON, a missing file, an edit
    /// whose text was not found.
    pub failed_calls: u32,
    pub test_runs: u32,
    pub files_changed: Vec<String>,
    /// What the model left in the files it changed, kept when the task was not solved.
    #[serde(default, skip_serializing_if = "Files::is_empty")]
    pub work: Files,
    pub seconds: f64,
    pub thinking_signals: Vec<String>,
    /// The first 200 characters of the final answer.
    pub answer: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CodeCheckReport {
    pub version: String,
    pub disclaimer: String,
    /// Times the whole set was run.
    pub passes: u32,
    /// Tasks tried, and tasks solved every time.
    pub tasks: u32,
    pub solved: u32,
    /// Tasks solved in some passes but not all.
    pub sometimes: u32,
    /// Middle value of the time per attempt.
    pub median_seconds: f64,
    pub total_s: f64,
    pub tool_calls: u32,
    pub failed_calls: u32,
    pub errors: u32,
    /// Context each request had, when the engine reported it.
    #[serde(default)]
    pub context: Option<u64>,
    /// GPU energy of the whole run divided by the attempts solved. The GPU only, not the PC.
    #[serde(default)]
    pub gpu_wh_per_solved: Option<f64>,
    /// Tokens of the whole run, as the server counted them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TokenUsage>,
    /// The prices the user typed for a hosted model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<Price>,
    /// `usage` at `price`: an estimate, not the provider's bill.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    pub items: Vec<CodeCheckItem>,
}

pub fn summarize(items: Vec<CodeCheckItem>, passes: u32, total_s: f64) -> CodeCheckReport {
    let mut ids: Vec<&str> = vec![];
    for i in &items {
        if !ids.contains(&i.task.as_str()) {
            ids.push(&i.task);
        }
    }
    let of = |id: &str| items.iter().filter(|i| i.task == id).map(|i| i.solved).collect::<Vec<_>>();
    let solved = ids.iter().filter(|id| of(id).iter().all(|s| *s)).count() as u32;
    let any = ids.iter().filter(|id| of(id).iter().any(|s| *s)).count() as u32;
    let mut times: Vec<f64> = items.iter().map(|i| i.seconds).collect();
    times.sort_by(f64::total_cmp);
    let n = times.len();
    let median = if n == 0 { 0.0 } else { (times[(n - 1) / 2] + times[n / 2]) / 2.0 };
    CodeCheckReport {
        version: CODECHECK_VERSION.into(),
        disclaimer: DISCLAIMER.into(),
        passes,
        tasks: ids.len() as u32,
        solved,
        sometimes: any - solved,
        median_seconds: median,
        total_s,
        tool_calls: items.iter().map(|i| i.tool_calls).sum(),
        failed_calls: items.iter().map(|i| i.failed_calls).sum(),
        errors: items.iter().filter(|i| i.request_failed).count() as u32,
        context: None,
        gpu_wh_per_solved: None,
        usage: None,
        price: None,
        cost_usd: None,
        items,
    }
}

/// One attempt at one task.
pub async fn run_task<B: ChatBackend>(backend: &B, task: &Task, pass: u32, context: Option<u64>, max_tokens: u32, limit: Duration, cancel: &AtomicBool) -> CodeCheckItem {
    let project = Project::new(&task.files);
    // The loop estimates 4 characters a token; code takes nearer 3, so it gets a smaller budget.
    let context = context.map(|c| c * 3 / 4);
    let opts = LoopOptions { max_steps: MAX_STEPS, context_tokens: context, reply_tokens: max_tokens as u64, loadout: false, ..Default::default() };
    let messages = vec![json!({"role": "system", "content": SYSTEM}), json!({"role": "user", "content": task.prompt})];
    let mut item = CodeCheckItem { task: task.id.clone(), title: task.title.clone(), kind: task.kind.clone(), pass, ..Default::default() };
    let started = Instant::now();
    let tools = bindings();
    let run = agent::run_loop(backend, &project, &Yes, &tools, messages, &opts, cancel, |e| match e {
        LoopEvent::Assistant { step, reasoning, .. } => {
            item.steps = step;
            if !reasoning.trim().is_empty() && item.thinking_signals.is_empty() {
                item.thinking_signals.push("reasoning_text".into());
            }
        }
        LoopEvent::Call { call } if call.tool == "run_tests" => item.test_runs += 1,
        LoopEvent::Result { ok, .. } => {
            item.tool_calls += 1;
            item.failed_calls += u32::from(!ok);
        }
        _ => {}
    });
    let out = tokio::time::timeout(limit, run).await;
    item.seconds = started.elapsed().as_secs_f64();

    let files = project.files();
    item.files_changed = files.iter().filter(|(p, s)| !is_test_file(p) && task.files.get(*p) != Some(s)).map(|(p, _)| p.clone()).collect();
    let ended = match out {
        Err(_) => Some(format!("ran out of time ({} minutes)", limit.as_secs() / 60)),
        Ok(Err(e)) if agent::is_cut_call_error(&e) => Some("its tool calls were cut off before they were complete".into()),
        Ok(Err(e)) => {
            item.request_failed = true;
            item.problem = Some(format!("request failed: {e}"));
            return item;
        }
        Ok(Ok(o)) => {
            item.answer = o.answer.chars().take(200).collect();
            match o.reason {
                StopReason::Answered => None,
                StopReason::MaxSteps => Some(format!("still working after {MAX_STEPS} steps")),
                StopReason::Cancelled => Some("cancelled".into()),
            }
        }
    };
    // Whatever stopped it, the project it left behind is what counts.
    match grade(task, &files) {
        Ok(r) => {
            item.hidden_passed = r.passed;
            item.hidden_total = r.registered;
            item.solved = r.ok();
            if !item.solved {
                item.work = item.files_changed.iter().filter_map(|p| Some((p.clone(), files.get(p)?.clone()))).collect();
                let tests = if item.files_changed.is_empty() {
                    if super::toolcheck::looks_like_text_call(&item.answer) { "wrote tool calls as text instead of making them".to_string() } else { "changed no files".to_string() }
                } else if let Some(f) = r.failures.first() {
                    format!("hidden test failed: {}: {}", f.name, f.error)
                } else {
                    format!("hidden tests stopped{}: {}", r.running.map(|t| format!(" in {t}")).unwrap_or_default(), r.stopped.unwrap_or_default())
                };
                item.problem = Some(match ended {
                    Some(e) => format!("{e}; {tests}"),
                    None => tests,
                });
            }
        }
        Err(e) => item.problem = Some(e.to_string()),
    }
    item
}

/// Every task `passes` times, one at a time. `cfg.suite` is ignored.
///
/// On a hosted model nothing about this PC is measured: no GPU sampling, no hardware in the
/// result, no warm-up request to pay for. The provider decides how much the model thinks, so the
/// result says "default".
pub async fn run(cfg: RunConfig, passes: u32, spend: Spend, opts: RunOptions, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    let hosted = cfg.target().hosted;
    run_on(cfg, hosted, passes, spend, opts, cancel, on_progress).await
}

async fn run_on(mut cfg: RunConfig, hosted: bool, passes: u32, spend: Spend, opts: RunOptions, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    if !(1..=MAX_PASSES).contains(&passes) {
        return Err(Error::Invalid(format!("passes must be 1 to {MAX_PASSES}, not {passes}")));
    }
    spend.check()?;
    if hosted {
        cfg.thinking = "default".into();
        cfg.overrides = thinking::overrides("default");
        cfg.profile = None;
        cfg.hardware = None;
    }
    let meter = Arc::new(Meter::new(spend));
    let client = runner::http_client()?;
    let max_tokens = max_tokens_for(&cfg.thinking);
    let set = tasks::tasks();
    let sampler = runner::start_gpu(opts.gpu_sampling && !hosted, &on_progress);
    if cfg.warmup && !hosted {
        on_progress(Progress::Warmup);
        let _ = runner::warm_up(&client, &cfg).await;
    }
    let engine_state = if hosted { None } else { runner::engine_snapshot(&client, &cfg).await };
    let context = engine_state.as_ref().and_then(|s| s.context);
    // A small context leaves less for the reply, or nothing would be left for the project.
    let max_tokens = context.map_or(max_tokens, |c| max_tokens.min((c / 3).max(1024) as u32));
    let started = Instant::now();
    let total = set.len() as u32 * passes;
    let mut items: Vec<CodeCheckItem> = vec![];
    'all: for pass in 1..=passes {
        let mut overrides = cfg.overrides.clone();
        if let Some(o) = overrides.as_object_mut() {
            for k in ["temperature", "top_k", "top_p", "min_p", "seed"] {
                o.remove(k);
            }
            // Once: greedy, like the other checks. More than once: a little chance and a new
            // seed each time, or every pass would repeat the first.
            o.insert("temperature".into(), json!(if passes == 1 { 0.0 } else { 0.6 }));
            if passes > 1 {
                o.insert("seed".into(), json!(pass));
            }
        }
        let mut backend = OpenAiBackend::new(&cfg.base_url, &cfg.model, cfg.api_key.clone(), overrides, max_tokens)?;
        backend.hosted = hosted;
        backend.meter = Some(meter.clone());
        for task in &set {
            if cancel.load(Ordering::Relaxed) {
                break 'all;
            }
            let item = run_task(&backend, task, pass, context, max_tokens, TASK_LIMIT, &cancel).await;
            if cancel.load(Ordering::Relaxed) {
                break 'all;
            }
            // The task the limit cut short says nothing about the model.
            if meter.stopped() {
                break 'all;
            }
            // A wrong key, model name or address fails every task the same way.
            if hosted && items.is_empty() && item.request_failed {
                return Err(Error::Http(item.problem.unwrap_or_default()));
            }
            on_progress(Progress::CodeCheck {
                done: items.len() as u32 + 1,
                total,
                id: task.id.clone(),
                title: task.title.clone(),
                solved: item.solved,
                seconds: item.seconds,
                problem: item.problem.clone(),
            });
            items.push(item);
        }
    }
    let mut report = summarize(items, passes, started.elapsed().as_secs_f64());
    report.context = context;
    let gpu = runner::finish_gpu(sampler);
    let solved_attempts = report.items.iter().filter(|i| i.solved).count();
    report.gpu_wh_per_solved = gpu.as_ref().and_then(|g| g.power.as_ref()).filter(|p| solved_attempts > 0 && !p.partial).map(|p| p.energy_wh / solved_attempts as f64);
    let usage = meter.usage();
    report.usage = Some(usage).filter(|u| u.replies > u.unreported);
    report.price = spend.price;
    report.cost_usd = meter.cost_usd();
    on_progress(Progress::Finished);
    let mut r = runner::result_shell(&cfg, &RunOptions { run_type: Some("code-check".into()), ..opts });
    r.engine_state = engine_state;
    r.suite = CODECHECK_VERSION.into();
    r.validity_notes.push(DISCLAIMER.into());
    if let Some(c) = context.filter(|c| *c < CONTEXT_WANTED) {
        r.validity_notes.push(format!("each request had {c} tokens of context; load the model with at least {CONTEXT_WANTED} so that long tasks fit"));
        r.validity = Validity::Noisy;
    }
    if report.errors > 0 {
        r.validity_notes.push(format!("{} of {total} attempts failed as requests", report.errors));
        r.validity = if report.errors * 10 > total { Validity::Invalid } else { Validity::Noisy };
    }
    if report.cost_usd.is_some() {
        r.validity_notes.push("the cost is an estimate: the tokens the provider reported at the prices typed in, not its bill".into());
        if usage.cached_tokens > 0 && spend.price.is_some_and(|p| p.cached_per_m.is_none()) {
            r.validity_notes.push("no price for cached input was given, so it is counted at the full input price".into());
        }
        if meter.lost() > 0 {
            r.validity_notes.push(format!("{} replies never arrived; the provider may still charge for them", meter.lost()));
        }
    } else if spend.price.is_some() && usage.unreported > 0 {
        r.validity_notes.push(format!("no cost: {} of {} replies came without a token count", usage.unreported, usage.replies));
    }
    if meter.waited_s() >= 1.0 {
        r.validity_notes.push(format!("waited {:.0} s because the provider was busy or limiting requests; the times include it", meter.waited_s()));
    }
    if meter.stopped() {
        r.validity = Validity::Invalid;
        r.validity_notes.push(format!("stopped by the spending limit after {} of {total} attempts", report.items.len()));
    }
    if cancel.load(Ordering::Relaxed) {
        r.validity = Validity::Invalid;
        r.validity_notes.push("the run was cancelled before it finished".into());
    }
    if let Some(g) = &gpu {
        r.validity_notes.extend(g.notes.iter().cloned());
    }
    r.gpu = gpu;
    let obs = thinking::observe(report.items.iter().filter(|i| !i.request_failed).map(|i| (i.thinking_signals.as_slice(), 0, 0)));
    r.code_check = Some(report);
    r.set_observed(obs);
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Replies from a script, in order.
    struct Script(Mutex<std::collections::VecDeque<Value>>);
    impl ChatBackend for Script {
        fn complete(&self, _m: &[Value], _t: &[Value]) -> impl std::future::Future<Output = Result<Value>> + Send {
            let r = self.0.lock().unwrap().pop_front();
            async move { r.ok_or_else(|| Error::Http("HTTP 500".into())) }
        }
    }
    /// One good reply, then only replies cut inside a tool call, as llama-server reports them.
    struct CutAfter(Mutex<Option<Value>>);
    impl ChatBackend for CutAfter {
        fn complete(&self, _m: &[Value], _t: &[Value]) -> impl std::future::Future<Output = Result<Value>> + Send {
            let r = self.0.lock().unwrap().take();
            async move { r.ok_or_else(|| Error::Http("HTTP 500: Failed to parse tool call arguments as JSON".into())) }
        }
    }
    fn calls(list: &[(&str, Value)]) -> Value {
        let c: Vec<Value> = list.iter().enumerate().map(|(i, (n, a))| json!({"id": format!("c{i}"), "type": "function", "function": {"name": format!("project__{n}"), "arguments": a.to_string()}})).collect();
        json!({"content": "", "tool_calls": c})
    }
    async fn go(task: &Task, replies: Vec<Value>) -> CodeCheckItem {
        run_task(&Script(Mutex::new(replies.into())), task, 1, None, 1024, TASK_LIMIT, &AtomicBool::new(false)).await
    }

    /// A pretend paid API that solves every task: it is busy once, refuses
    /// `temperature` and reports 1,000 tokens in and 100 out per reply.
    fn paid_api(seen: Arc<Mutex<Vec<Value>>>) -> String {
        let set = tasks::tasks();
        crate::bench::testserver::serve(move |b| {
            let n = {
                let mut s = seen.lock().unwrap();
                s.push(b.clone());
                s.len()
            };
            if n == 1 {
                return (429, "application/json", r#"{"error":{"message":"slow down"}}"#.into());
            }
            if b.get("temperature").is_some() {
                return (400, "application/json", r#"{"error":{"message":"Unsupported parameter: 'temperature'"}}"#.into());
            }
            let m = b["messages"].as_array().unwrap();
            let message = if m.iter().any(|x| x["role"] == "tool") {
                json!({"role": "assistant", "content": "Fixed."})
            } else {
                let t = set.iter().find(|t| m[1]["content"] == json!(t.prompt)).unwrap();
                let writes: Vec<(&str, Value)> = t.solution.iter().map(|(p, s)| ("write_file", json!({"path": p, "content": s}))).collect();
                calls(&writes)
            };
            (200, "application/json", json!({"choices": [{"message": message}], "usage": {"prompt_tokens": 1000, "completion_tokens": 100, "prompt_tokens_details": {"cached_tokens": 400}}}).to_string())
        })
    }

    async fn paid_run(url: &str, limit_usd: Option<f64>) -> Result<BenchResult> {
        let mut cfg = runner::tests::cfg(url, "off", crate::bench::suite::suite("quick").unwrap());
        cfg.api_key = Some("sk-secret".into());
        cfg.engine = crate::engines::EngineKind::OpenAiCompatible;
        cfg.model = "frontier-1".into();
        let price = Price { input_per_m: 10.0, cached_per_m: Some(1.0), output_per_m: 50.0 };
        let opts = RunOptions { gpu_sampling: true, run_type: None, group: None, label: None };
        run_on(cfg, true, 1, Spend { price: Some(price), limit_usd }, opts, Arc::default(), Arc::new(|_| {})).await
    }

    #[tokio::test]
    async fn a_hosted_model_is_run_counted_and_priced() {
        let seen = Arc::new(Mutex::new(vec![]));
        let r = paid_run(&paid_api(seen.clone()), None).await.unwrap();
        let c = r.code_check.as_ref().unwrap();
        assert_eq!((c.tasks, c.solved, c.errors), (10, 10, 0), "{:?}", c.items.iter().find(|i| !i.solved).map(|i| &i.problem));
        let u = c.usage.unwrap();
        assert_eq!((u.replies, u.input_tokens, u.cached_tokens, u.output_tokens), (20, 20_000, 8_000, 2_000));
        assert!((c.cost_usd.unwrap() - (0.12 + 0.008 + 0.1)).abs() < 1e-9, "{:?}", c.cost_usd);
        assert_eq!((r.thinking.as_str(), r.hardware.is_none(), r.gpu.is_none()), ("default", true, true));
        assert!(r.validity == Validity::Valid && r.validity_notes.iter().any(|n| n.contains("busy")), "{:?}", r.validity_notes);
        assert!(!serde_json::to_string(&r).unwrap().contains("sk-secret"));
        // No warm-up to pay for, and only fields a hosted API takes.
        let seen = seen.lock().unwrap();
        assert!(seen[0]["messages"][0]["content"] == json!(SYSTEM) && seen[0].get("chat_template_kwargs").is_none() && seen[0].get("max_completion_tokens").is_some());
    }

    #[tokio::test]
    async fn the_spending_limit_ends_the_run_and_keeps_what_finished() {
        let r = paid_run(&paid_api(Arc::default()), Some(0.05)).await.unwrap();
        let c = r.code_check.as_ref().unwrap();
        // $0.0114 a reply, two replies a task: the fifth reply crosses the limit.
        assert_eq!((c.tasks, c.solved, c.errors, c.usage.unwrap().replies), (2, 2, 0, 5));
        assert!(r.validity == Validity::Invalid && r.validity_notes.iter().any(|n| n.contains("spending limit after 2 of 10")), "{:?}", r.validity_notes);
    }

    #[tokio::test]
    async fn a_refused_key_ends_the_run_at_once_without_repeating_it() {
        let hits = Arc::new(Mutex::new(0));
        let n = hits.clone();
        let url = crate::bench::testserver::serve(move |_| {
            *n.lock().unwrap() += 1;
            (401, "application/json", r#"{"error":{"message":"Incorrect API key provided: sk-secret"}}"#.into())
        });
        let e = paid_run(&url, None).await.unwrap_err().to_string();
        assert!(e.contains("401") && e.contains("[key]") && !e.contains("sk-secret"), "{e}");
        assert_eq!(*hits.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn hidden_tests_decide_not_the_answer() {
        let set = tasks::tasks();
        let t = &set[0];
        let write = |f: &Files| calls(&[("read_file", json!({"path": "./src/pages.js"})), ("write_file", json!({"path": "/src/pages.js", "content": f["src/pages.js"]})), ("run_tests", json!({}))]);
        let good = go(t, vec![write(&t.solution), json!({"content": "Fixed."})]).await;
        assert!(good.solved, "{:?}", good.problem);
        assert_eq!((good.steps, good.tool_calls, good.failed_calls, good.test_runs), (2, 3, 0, 1));
        assert_eq!(good.files_changed, ["src/pages.js"]);
        assert_eq!(good.hidden_passed, good.hidden_total);

        let bad = go(t, vec![write(&t.wrong), json!({"content": "Fixed."})]).await;
        assert!(!bad.solved);
        assert_eq!(bad.work["src/pages.js"], t.wrong["src/pages.js"]);
        assert!(bad.problem.unwrap().starts_with("hidden test failed: an empty list"));

        let lazy = go(t, vec![json!({"content": "Change floor to ceil."})]).await;
        assert_eq!(lazy.problem.as_deref(), Some("changed no files"));
        assert!(good.work.is_empty() && lazy.work.is_empty());

        // Replies cut inside a tool call: what was done before them is still graded.
        let r = run_task(&CutAfter(Mutex::new(Some(write(&t.solution)))), t, 1, None, 1024, TASK_LIMIT, &AtomicBool::new(false)).await;
        assert!(r.solved && !r.request_failed, "{:?}", r.problem);
        let failed = go(t, vec![]).await;
        assert!(failed.request_failed && !failed.solved);
    }

    #[test]
    fn the_project_tools_stay_inside_the_project() {
        let p = Project::new(&tasks::tasks()[0].files);
        assert!(p.call("read_file", &json!({"path": "../etc/passwd"})).unwrap_err().contains("not a path in the project"));
        assert!(p.call("write_file", &json!({"path": "test/pages.test.js", "content": ""})).unwrap_err().contains("cannot be changed"));
        p.call("write_file", &json!({"path": "test/mine.test.js", "content": "test('mine', () => assert.equal(1, 1));"})).unwrap();
        assert!(p.call("write_file", &json!({"path": "test/../src/a.js", "content": ""})).is_err());
        assert!(p.call("write_file", &json!({"path": "src/new.js"})).unwrap_err().contains("content"));
        assert!(p.call("edit_file", &json!({"path": "src/pages.js", "old_text": "size", "new_text": "x"})).unwrap_err().contains("times"));
        assert!(p.call("edit_file", &json!({"path": "src/pages.js", "old_text": "nope", "new_text": "x"})).unwrap_err().contains("not found"));
        p.call("edit_file", &json!({"path": "src\\pages.js", "old_text": "Math.floor", "new_text": "Math.ceil"})).unwrap();
        assert!(p.call("run_tests", &json!({})).unwrap().starts_with("3 of 3 tests passed"));
        assert_eq!(p.call("list_files", &json!({})).unwrap(), "src/pages.js\ntest/mine.test.js\ntest/pages.test.js");
    }

    #[test]
    fn a_task_counts_as_solved_only_when_every_pass_solves_it() {
        let it = |task: &str, pass: u32, solved: bool, seconds: f64| CodeCheckItem { task: task.into(), pass, solved, seconds, ..Default::default() };
        let r = summarize(vec![it("a", 1, true, 1.0), it("b", 1, true, 2.0), it("c", 1, false, 9.0), it("a", 2, true, 3.0), it("b", 2, false, 4.0), it("c", 2, false, 5.0)], 2, 24.0);
        assert_eq!((r.tasks, r.solved, r.sometimes, r.median_seconds), (3, 1, 1, 3.5));
        assert_eq!(summarize(vec![], 1, 0.0).median_seconds, 0.0);
    }
}
