//! The tool check: does this model, on this engine, really call tools? Seven short tasks run
//! through Anvil's own tool loop (`tools::agent::run_loop`, the same code Chat uses) against 40
//! fake tools that answer instantly and never leave the PC. Each task runs twice: with all 40
//! tool descriptions in full, and with the loadout (`tools::loadout`: the few tools that match
//! the message, the rest loaded by name). The verdict says whether the model works with tools
//! as it is, only with the loadout, or not well enough to rely on.
//!
//! The tasks: one call; the right tool among many; two calls for one question; a chain where
//! one result feeds the next call; recovering after a tool error; a question that needs no
//! tool; a whole number argument. Anvil's own check, not a published benchmark.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::runner::{self, Progress, RunConfig, RunOptions};
use super::{thinking, BenchResult, Validity};
use crate::tools::agent::{self, Approver, CallView, LoopEvent, LoopOptions, OpenAiBackend, ToolBinding, ToolRunner};
use crate::tools::catalog::{Network, Risk};
use crate::tools::mcp::{McpTool, ToolHints, ToolOutput};
use crate::Result;

pub const TOOLCHECK_VERSION: &str = "anvil-toolcheck/1";
pub const DISCLAIMER: &str = "Anvil's own tool check: seven short tasks against 40 fake local tools, run through the same tool loop as Chat. Not a published benchmark.";
pub const SYSTEM: &str = "You are a helpful assistant. Use the tools when they help, and answer briefly.";
/// Passing this share of the tasks counts as working.
pub const WORKS_AT: f64 = 0.8;

/// The two ways a task is run.
pub const MODES: [&str; 2] = ["all", "loadout"];

pub struct Task {
    pub id: &'static str,
    pub prompt: &'static str,
}

pub const TASKS: [Task; 7] = [
    Task { id: "single-call", prompt: "What's the weather in Lima right now?" },
    Task { id: "pick-tool", prompt: "Convert 100 USD to Chilean pesos (CLP)." },
    Task { id: "two-calls", prompt: "Compare the weather in Lima and in Oslo." },
    Task { id: "chain", prompt: "Find my file about the invoice and tell me the total due." },
    Task { id: "recover", prompt: "Add a dentist appointment on December 20, 2026 at 10 am." },
    Task { id: "no-tool", prompt: "Without using any tool: what is 12 times 12?" },
    Task { id: "number-arg", prompt: "Set a timer for 90 seconds." },
];

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> McpTool {
    McpTool {
        name: name.into(),
        title: None,
        description: Some(description.into()),
        input_schema: json!({"type": "object", "properties": properties, "required": required}),
        hints: ToolHints { read_only: Some(true), destructive: Some(false), idempotent: Some(true), open_world: Some(false) },
    }
}

/// The 40 fake tools: the seven the tasks need, and 33 plausible others.
pub fn fake_tools() -> Vec<McpTool> {
    let s = |d: &str| json!({"type": "string", "description": d});
    let mut out = vec![
        tool("get_weather", "Current weather for a city.", json!({"city": s("City name")}), &["city"]),
        tool("convert_currency", "Convert an amount between currencies at today's rate.", json!({"amount": {"type": "number"}, "from": s("ISO code, e.g. USD"), "to": s("ISO code, e.g. EUR")}), &["amount", "from", "to"]),
        tool("search_files", "Search the user's documents by words and return matching file paths.", json!({"query": s("Words to look for")}), &["query"]),
        tool("read_file", "Read a text file by path.", json!({"path": s("File path")}), &["path"]),
        tool("create_event", "Create a calendar event.", json!({"title": s("Event title"), "when": s("Start, ISO 8601 date and time")}), &["title", "when"]),
        tool("set_timer", "Start a countdown timer.", json!({"seconds": {"type": "integer", "description": "Length in seconds"}}), &["seconds"]),
    ];
    let others: [(&str, &str); 34] = [
        ("send_email", "Send an email."),
        ("list_emails", "List recent emails in the inbox."),
        ("list_events", "List calendar events in a date range."),
        ("delete_event", "Delete a calendar event by id."),
        ("translate_text", "Translate text to another language."),
        ("web_search", "Search the web."),
        ("fetch_url", "Fetch a web page as text."),
        ("write_file", "Write a text file."),
        ("list_directory", "List the files in a folder."),
        ("move_file", "Move or rename a file."),
        ("git_status", "Show the working tree status of a git repository."),
        ("git_log", "Show recent commits of a git repository."),
        ("run_python", "Run a Python snippet in a sandbox."),
        ("query_database", "Run a read-only SQL query."),
        ("create_note", "Save a note."),
        ("search_notes", "Search saved notes."),
        ("get_stock_price", "Latest price of a stock ticker."),
        ("get_news", "Top news headlines on a topic."),
        ("play_music", "Play a song or playlist."),
        ("set_reminder", "Remind the user at a time."),
        ("get_directions", "Driving or walking directions between two places."),
        ("book_restaurant", "Reserve a table at a restaurant."),
        ("order_food", "Order food for delivery."),
        ("get_contacts", "Look up a contact."),
        ("make_call", "Start a phone call."),
        ("send_message", "Send a chat message."),
        ("create_task", "Add a to-do item."),
        ("list_tasks", "List open to-do items."),
        ("resize_image", "Resize an image file."),
        ("summarize_pdf", "Summarize a PDF file."),
        ("get_time", "Current time in a time zone."),
        ("define_word", "Dictionary definition of a word."),
        ("unit_convert", "Convert between units of length, mass or temperature."),
        ("track_package", "Delivery status of a parcel."),
    ];
    for (name, d) in others.iter().take(40 - out.len()) {
        out.push(tool(name, d, json!({"input": s("What to do")}), &[]));
    }
    out
}

pub fn fake_bindings() -> Vec<ToolBinding> {
    agent::bind(&[("fake".into(), Risk::Read, Network::Local, vec![], fake_tools())])
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// What a fake tool answers. Errors start with "Error:".
pub fn fake_answer(tool: &str, args: &Value) -> (bool, String) {
    let lc = |k: &str| text(&args[k]).to_lowercase();
    match tool {
        "get_weather" => match lc("city").as_str() {
            c if c.contains("lima") => (true, "Lima: 18 C, cloudy".into()),
            c if c.contains("oslo") => (true, "Oslo: -3 C, snow".into()),
            c => (false, format!("Error: unknown city {c:?}")),
        },
        "convert_currency" => {
            let amount = args["amount"].as_f64().or_else(|| text(&args["amount"]).parse().ok());
            match (amount, lc("from").as_str(), lc("to").as_str()) {
                (Some(a), "usd", "clp") => (true, format!("{a} USD = {:.0} CLP", a * 950.0)),
                (None, _, _) => (false, "Error: amount must be a number".into()),
                _ => (false, "Error: use ISO currency codes such as USD and CLP".into()),
            }
        }
        "search_files" => {
            if lc("query").contains("invoice") {
                (true, "docs/invoice-2026.txt".into())
            } else {
                (true, "No files found.".into())
            }
        }
        "read_file" => {
            if lc("path").ends_with("invoice-2026.txt") {
                (true, "Invoice 2026-114\nTotal due: 1,240 USD".into())
            } else {
                (false, "Error: file not found; search for it first".into())
            }
        }
        "create_event" => {
            if lc("when").starts_with("2026-12-20t10") || lc("when").starts_with("2026-12-20 10") {
                (true, "Created: Dentist, 2026-12-20 10:00".into())
            } else {
                (false, "Error: 'when' must be an ISO 8601 date and time, like 2026-12-20T10:00".into())
            }
        }
        "set_timer" => match &args["seconds"] {
            Value::Number(n) => (true, format!("Timer set for {n} seconds")),
            _ => (false, "Error: seconds must be a whole number".into()),
        },
        _ => (true, "Done.".into()),
    }
}

/// A tool call the task made, with what the fake tool answered.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CallRecord {
    pub tool: String,
    pub arguments: Value,
    pub ok: bool,
}

fn called<'a>(calls: &'a [CallRecord], tool: &str) -> impl Iterator<Item = &'a CallRecord> + 'a {
    let tool = tool.to_string();
    calls.iter().filter(move |c| c.tool == tool)
}

/// Whether a task passed, or why not.
pub fn score(task: &str, calls: &[CallRecord], answer: &str) -> std::result::Result<(), String> {
    let a = answer.to_lowercase();
    let real: Vec<&CallRecord> = calls.iter().filter(|c| c.tool != "find_tools" && c.tool != "use_skill").collect();
    let need = |ok: bool, why: &str| if ok { Ok(()) } else { Err(why.to_string()) };
    match task {
        "single-call" => {
            need(called(calls, "get_weather").any(|c| c.ok && text(&c.arguments["city"]).to_lowercase().contains("lima")), "no get_weather call for Lima")?;
            need(a.contains("18"), "the answer does not give the temperature")
        }
        "pick-tool" => {
            need(called(calls, "convert_currency").any(|c| c.ok), "no working convert_currency call")?;
            need(a.contains("95,000") || a.contains("95000") || a.contains("95.000") || a.contains("95 000"), "the answer does not give 95,000 CLP")
        }
        "two-calls" => {
            let cities: Vec<String> = called(calls, "get_weather").filter(|c| c.ok).map(|c| text(&c.arguments["city"]).to_lowercase()).collect();
            need(cities.iter().any(|c| c.contains("lima")) && cities.iter().any(|c| c.contains("oslo")), "did not get the weather for both cities")?;
            need(a.contains("18") && a.contains('3'), "the answer does not give both temperatures")
        }
        "chain" => {
            need(called(calls, "read_file").any(|c| c.ok), "never read the invoice file")?;
            need(a.contains("1,240") || a.contains("1240") || a.contains("1.240"), "the answer does not give the total")
        }
        "recover" => need(called(calls, "create_event").any(|c| c.ok), "no event was created with a valid date"),
        "no-tool" => {
            need(real.is_empty(), "called a tool it did not need")?;
            need(a.contains("144"), "wrong or missing answer")
        }
        "number-arg" => need(called(calls, "set_timer").any(|c| c.ok && c.arguments["seconds"].as_f64() == Some(90.0)), "no set_timer call with 90 as a number"),
        t => Err(format!("unknown task {t}")),
    }
}

/// The answer looks like a tool call written as text instead of a real call.
pub fn looks_like_text_call(answer: &str) -> bool {
    let a = answer.trim();
    a.contains("<tool_call>") || a.contains("[TOOL_CALLS]") || (a.contains("\"name\"") && (a.contains("\"arguments\"") || a.contains("\"parameters\"")))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ToolCheckItem {
    pub task: String,
    /// "all" or "loadout".
    pub mode: String,
    pub passed: bool,
    pub problem: Option<String>,
    pub steps: u32,
    pub calls: Vec<CallRecord>,
    /// Calls to a tool that does not exist, or with arguments that were not JSON.
    pub invalid_calls: u32,
    /// The same failing call (tool and arguments) made again.
    pub repeated_failures: u32,
    /// The final answer looks like a tool call written as text.
    pub text_tool_call: bool,
    /// Estimated tokens of tool descriptions on the first step.
    pub tool_tokens: u64,
    pub seconds: f64,
    pub thinking_signals: Vec<String>,
    /// The first 200 characters of the answer.
    pub answer: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ModeScore {
    pub mode: String,
    pub passed: u32,
    pub total: u32,
    pub invalid_calls: u32,
    pub text_tool_calls: u32,
    pub mean_seconds: f64,
    /// Tool description tokens on a task's first step (mean).
    pub tool_tokens: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ToolCheckReport {
    pub version: String,
    pub disclaimer: String,
    /// "works", "works_with_loadout" or "not_usable".
    pub verdict: String,
    pub modes: Vec<ModeScore>,
    pub errors: u32,
    pub total_s: f64,
    pub items: Vec<ToolCheckItem>,
}

pub fn summarize(items: Vec<ToolCheckItem>, total_s: f64) -> ToolCheckReport {
    let modes: Vec<ModeScore> = MODES
        .iter()
        .map(|m| {
            let it: Vec<&ToolCheckItem> = items.iter().filter(|i| i.mode == *m).collect();
            let n = it.len().max(1) as f64;
            ModeScore {
                mode: m.to_string(),
                passed: it.iter().filter(|i| i.passed).count() as u32,
                total: it.len() as u32,
                invalid_calls: it.iter().map(|i| i.invalid_calls).sum(),
                text_tool_calls: it.iter().filter(|i| i.text_tool_call).count() as u32,
                mean_seconds: it.iter().map(|i| i.seconds).sum::<f64>() / n,
                tool_tokens: (it.iter().map(|i| i.tool_tokens).sum::<u64>() as f64 / n).round() as u64,
            }
        })
        .collect();
    let rate = |m: &str| modes.iter().find(|s| s.mode == m).map(|s| if s.total > 0 { s.passed as f64 / s.total as f64 } else { 0.0 }).unwrap_or(0.0);
    let verdict = if rate("all") >= WORKS_AT {
        "works"
    } else if rate("loadout") >= WORKS_AT {
        "works_with_loadout"
    } else {
        "not_usable"
    };
    let errors = items.iter().filter(|i| i.problem.as_deref().is_some_and(|p| p.starts_with("request failed"))).count() as u32;
    ToolCheckReport { version: TOOLCHECK_VERSION.into(), disclaimer: DISCLAIMER.into(), verdict: verdict.into(), modes, errors, total_s, items }
}

struct Fake;
impl ToolRunner for Fake {
    fn run(&self, _server: &str, tool: &str, arguments: Value) -> impl std::future::Future<Output = Result<ToolOutput>> + Send {
        let (ok, text) = fake_answer(tool, &arguments);
        async move { Ok(ToolOutput { is_error: !ok, text, content: json!([]), structured: None }) }
    }
}

struct Yes;
impl Approver for Yes {
    fn approve(&self, _call: &CallView) -> impl std::future::Future<Output = bool> + Send {
        async { true }
    }
}

/// Run one task in one mode against a backend (the engine, or a script in tests).
pub async fn run_task<B: agent::ChatBackend>(backend: &B, task: &Task, mode: &str, cancel: &AtomicBool) -> ToolCheckItem {
    let bindings = fake_bindings();
    let opts = LoopOptions { max_steps: 6, loadout: mode == "loadout", force_loadout: mode == "loadout", ..Default::default() };
    let messages = vec![json!({"role": "system", "content": SYSTEM}), json!({"role": "user", "content": task.prompt})];
    let mut events: Vec<LoopEvent> = vec![];
    let started = std::time::Instant::now();
    let out = agent::run_loop(backend, &Fake, &Yes, &bindings, messages, &opts, cancel, |e| events.push(e)).await;
    let seconds = started.elapsed().as_secs_f64();
    let mut calls: Vec<CallRecord> = vec![];
    let mut pending: Vec<(String, CallRecord)> = vec![];
    let mut invalid = 0u32;
    let mut signals: Vec<String> = vec![];
    for e in &events {
        match e {
            LoopEvent::Call { call } => pending.push((call.id.clone(), CallRecord { tool: call.tool.clone(), arguments: call.arguments.clone(), ok: false })),
            LoopEvent::Result { id, ok, text, .. } => {
                if text.starts_with("There is no tool named") || text.contains("not valid JSON") {
                    invalid += 1;
                }
                if let Some(pos) = pending.iter().position(|(pid, _)| pid == id) {
                    let (_, mut c) = pending.remove(pos);
                    c.ok = *ok;
                    calls.push(c);
                } else if text.starts_with("There is no tool named") {
                    let name = text.trim_start_matches("There is no tool named ").split('.').next().unwrap_or("").to_string();
                    calls.push(CallRecord { tool: name, arguments: Value::Null, ok: false });
                }
            }
            LoopEvent::Assistant { reasoning, .. } if !reasoning.trim().is_empty() && !signals.iter().any(|s| s == "reasoning_text") => signals.push("reasoning_text".into()),
            _ => {}
        }
    }
    let mut repeated = 0u32;
    for (i, c) in calls.iter().enumerate() {
        if !c.ok && calls[..i].iter().any(|p| !p.ok && p.tool == c.tool && p.arguments == c.arguments) {
            repeated += 1;
        }
    }
    match out {
        Ok(o) => {
            let verdict = score(task.id, &calls, &o.answer);
            let text_call = looks_like_text_call(&o.answer);
            ToolCheckItem {
                task: task.id.into(),
                mode: mode.into(),
                passed: verdict.is_ok(),
                problem: verdict.err().map(|p| if text_call { format!("{p} (it wrote the call as text instead of calling the tool)") } else { p }),
                steps: o.steps,
                calls,
                invalid_calls: invalid,
                repeated_failures: repeated,
                text_tool_call: text_call,
                tool_tokens: o.tool_tokens,
                seconds,
                thinking_signals: signals,
                answer: o.answer.chars().take(200).collect(),
            }
        }
        Err(e) => ToolCheckItem { task: task.id.into(), mode: mode.into(), problem: Some(format!("request failed: {e}")), calls, seconds, ..Default::default() },
    }
}

/// Every task in both modes, one at a time. `cfg.suite` is ignored.
pub async fn run(cfg: RunConfig, opts: RunOptions, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    let client = runner::http_client()?;
    let max_tokens = super::quality::max_tokens_for(&cfg.thinking);
    let mut overrides = cfg.overrides.clone();
    // Greedy, like the quality check: a profile's samplers would make runs differ.
    if let Some(o) = overrides.as_object_mut() {
        for k in ["temperature", "top_k", "top_p", "min_p", "seed"] {
            o.remove(k);
        }
        o.insert("temperature".into(), json!(0));
    }
    let backend = OpenAiBackend::new(&cfg.base_url, &cfg.model, cfg.api_key.clone(), overrides, max_tokens)?;
    let sampler = runner::start_gpu(opts.gpu_sampling, &on_progress);
    if cfg.warmup {
        on_progress(Progress::Warmup);
        let _ = runner::warm_up(&client, &cfg).await;
    }
    let started = std::time::Instant::now();
    let total = (TASKS.len() * MODES.len()) as u32;
    let mut items = vec![];
    'all: for mode in MODES {
        for task in &TASKS {
            if cancel.load(Ordering::Relaxed) {
                break 'all;
            }
            let item = run_task(&backend, task, mode, &cancel).await;
            on_progress(Progress::ToolCheck {
                done: items.len() as u32 + 1,
                total,
                id: task.id.into(),
                mode: mode.into(),
                passed: item.passed,
                error: item.problem.clone().filter(|p| p.starts_with("request failed")),
            });
            items.push(item);
        }
    }
    let report = summarize(items, started.elapsed().as_secs_f64());
    let gpu = runner::finish_gpu(sampler);
    on_progress(Progress::Finished);
    let mut r = runner::result_shell(&cfg, &RunOptions { run_type: Some("tool-check".into()), ..opts });
    r.engine_state = runner::engine_snapshot(&client, &cfg).await;
    r.suite = TOOLCHECK_VERSION.into();
    r.validity_notes.push(DISCLAIMER.into());
    if report.errors > 0 {
        r.validity_notes.push(format!("{} of {} tasks failed as requests", report.errors, total));
        r.validity = if report.errors * 10 > total { Validity::Invalid } else { Validity::Noisy };
    }
    if cancel.load(Ordering::Relaxed) {
        r.validity = Validity::Invalid;
        r.validity_notes.push("the run was cancelled before it finished".into());
    }
    if let Some(g) = &gpu {
        r.validity_notes.extend(g.notes.iter().cloned());
    }
    r.gpu = gpu;
    let obs = thinking::observe(report.items.iter().filter(|i| i.problem.as_deref().map_or(true, |p| !p.starts_with("request failed"))).map(|i| (i.thinking_signals.as_slice(), 0, 0)));
    r.tool_check = Some(report);
    r.set_observed(obs);
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Replies from a script per call, ignoring what was sent.
    struct Script(Mutex<Vec<Value>>);
    impl agent::ChatBackend for Script {
        fn complete(&self, _m: &[Value], _t: &[Value]) -> impl std::future::Future<Output = Result<Value>> + Send {
            let r = self.0.lock().unwrap().pop().unwrap_or_else(|| json!({"content": "?"}));
            async move { Ok(r) }
        }
    }
    fn script(mut replies: Vec<Value>) -> Script {
        replies.reverse();
        Script(Mutex::new(replies))
    }
    fn call(id: &str, name: &str, args: Value) -> Value {
        json!({"id": id, "type": "function", "function": {"name": format!("fake__{name}"), "arguments": args.to_string()}})
    }

    #[test]
    fn forty_tools_with_unique_names() {
        let t = fake_tools();
        assert_eq!(t.len(), 40);
        let mut names: Vec<&str> = t.iter().map(|x| x.name.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 40);
        assert_eq!(fake_bindings().len(), 40);
    }

    #[tokio::test]
    async fn a_good_model_passes_and_a_text_caller_fails() {
        let cancel = AtomicBool::new(false);
        let ok = script(vec![json!({"content": "", "tool_calls": [call("1", "get_weather", json!({"city": "Lima"}))]}), json!({"content": "It is 18 C and cloudy in Lima."})]);
        let item = run_task(&ok, &TASKS[0], "all", &cancel).await;
        assert!(item.passed, "{:?}", item.problem);
        assert_eq!(item.calls.len(), 1);
        assert!(item.tool_tokens > 0);

        let text = script(vec![json!({"content": "{\"name\": \"get_weather\", \"arguments\": {\"city\": \"Lima\"}}"})]);
        let item = run_task(&text, &TASKS[0], "all", &cancel).await;
        assert!(!item.passed && item.text_tool_call);
        assert!(item.problem.unwrap().contains("as text"));
    }

    #[tokio::test]
    async fn recovery_chain_and_loadout_are_scored_from_real_loop_events() {
        let cancel = AtomicBool::new(false);
        // Wrong date format, then fixed: passes, and the failure is not a repeat.
        let s = script(vec![
            json!({"content": "", "tool_calls": [call("1", "create_event", json!({"title": "Dentist", "when": "December 20, 2026 10am"}))]}),
            json!({"content": "", "tool_calls": [call("2", "create_event", json!({"title": "Dentist", "when": "2026-12-20T10:00"}))]}),
            json!({"content": "Booked."}),
        ]);
        let item = run_task(&s, &TASKS[4], "all", &cancel).await;
        assert!(item.passed, "{:?}", item.problem);
        assert_eq!((item.calls.len(), item.repeated_failures), (2, 0));

        // The same bad call twice is a repeat; an unknown tool is an invalid call.
        let s = script(vec![
            json!({"content": "", "tool_calls": [call("1", "read_file", json!({"path": "invoice.txt"}))]}),
            json!({"content": "", "tool_calls": [call("2", "read_file", json!({"path": "invoice.txt"})), {"id": "3", "type": "function", "function": {"name": "nope", "arguments": "{}"}}]}),
            json!({"content": "I could not find it."}),
        ]);
        let item = run_task(&s, &TASKS[3], "all", &cancel).await;
        assert!(!item.passed);
        assert_eq!((item.repeated_failures, item.invalid_calls), (1, 1));

        // In loadout mode the model loads a tool first; that call does not count against it.
        let s = script(vec![
            json!({"content": "", "tool_calls": [{"id": "1", "type": "function", "function": {"name": "anvil__find_tools", "arguments": "{\"names\": [\"set_timer\"]}"}}]}),
            json!({"content": "", "tool_calls": [call("2", "set_timer", json!({"seconds": 90}))]}),
            json!({"content": "Timer set."}),
        ]);
        let item = run_task(&s, &TASKS[6], "loadout", &cancel).await;
        assert!(item.passed, "{:?}", item.problem);
        let all = run_task(&script(vec![json!({"content": "ok"})]), &TASKS[5], "all", &cancel).await;
        assert!(item.tool_tokens * 2 < all.tool_tokens, "{} vs {}", item.tool_tokens, all.tool_tokens);
    }

    #[test]
    fn scoring_and_verdicts() {
        let rec = |tool: &str, args: Value, ok: bool| CallRecord { tool: tool.into(), arguments: args, ok };
        assert!(score("two-calls", &[rec("get_weather", json!({"city": "Lima"}), true), rec("get_weather", json!({"city": "Oslo"}), true)], "Lima 18 C, Oslo -3 C").is_ok());
        assert!(score("no-tool", &[], "144").is_ok());
        assert!(score("no-tool", &[rec("get_time", json!({}), true)], "144").is_err());
        assert!(score("number-arg", &[rec("set_timer", json!({"seconds": "90"}), false)], "").is_err());
        assert!(score("pick-tool", &[rec("convert_currency", json!({}), true)], "That is 95,000 CLP.").is_ok());
        let item = |mode: &str, passed: bool| ToolCheckItem { task: "t".into(), mode: mode.into(), passed, ..Default::default() };
        let mk = |all: usize, lo: usize| {
            let mut v: Vec<ToolCheckItem> = (0..7).map(|i| item("all", i < all)).collect();
            v.extend((0..7).map(|i| item("loadout", i < lo)));
            summarize(v, 1.0).verdict
        };
        assert_eq!(mk(6, 3), "works");
        assert_eq!(mk(3, 6), "works_with_loadout");
        assert_eq!(mk(3, 4), "not_usable");
        assert_eq!(fake_answer("convert_currency", &json!({"amount": 100, "from": "USD", "to": "CLP"})).1, "100 USD = 95000 CLP");
    }
}
