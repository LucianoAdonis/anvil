//! The tool-calling loop: send the conversation and the tools to an OpenAI-compatible engine,
//! run the tool calls it asks for through MCP, feed the results back, and repeat until the model
//! answers in plain text or `max_steps` is reached.
//!
//! Safety: every call is reported as an event before it runs. A call that can write, run code,
//! browse or reach the internet waits for the approver (the UI asks the user); only read-only
//! local tools and tools the user allowed run without asking. Nothing runs silently.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::catalog::{Network, Risk};
use super::loadout::{self, SkillOffer};
use super::mcp::{McpTool, Sessions, ToolOutput};
use crate::{Error, Result};

/// One MCP tool offered to the model.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolBinding {
    /// Name the model sees: `<server>__<tool>`, only `[A-Za-z0-9_-]`, at most 64 characters.
    pub function: String,
    pub server: String,
    pub tool: McpTool,
    pub risk: Risk,
    pub network: Network,
    /// The user allowed this tool to run without asking.
    pub allowed: bool,
    /// The tool's own read-only hint may skip approval: only for catalog servers. The MCP spec
    /// says never to decide on hints from an untrusted server, and a custom one is untrusted.
    #[serde(default = "yes")]
    pub trust_hints: bool,
}

fn yes() -> bool {
    true
}

/// Whether a chat endpoint is on this PC (`localhost`, `127.0.0.0/8`, `::1`). Tool results go to
/// the model's endpoint, so with any other one every call waits for approval.
pub fn is_loopback_url(url: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(url) else { return false };
    let Some(host) = u.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// A loopback gateway can still send results off this PC. Engine metadata may tighten
/// the policy for a model, but it cannot override an off-device host or a cloud tag.
pub fn remote_model(url: &str, model: &str, advertised_remote: bool) -> bool {
    advertised_remote || !is_loopback_url(url) || crate::engines::is_cloud_tag(model)
}

fn clean(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect()
}

/// Bind every server's tools, giving each a unique function name.
pub fn bind(servers: &[(String, Risk, Network, Vec<String>, Vec<McpTool>)]) -> Vec<ToolBinding> {
    let mut out: Vec<ToolBinding> = vec![];
    for (server, risk, network, allowed, tools) in servers {
        for t in tools {
            let mut name: String = format!("{}__{}", clean(server), clean(&t.name)).chars().take(64).collect();
            let mut n = 2;
            while out.iter().any(|b| b.function == name) {
                let suffix = format!("_{n}");
                name = name.chars().take(64 - suffix.len()).collect::<String>() + &suffix;
                n += 1;
            }
            out.push(ToolBinding { function: name, server: server.clone(), tool: t.clone(), risk: *risk, network: *network, allowed: allowed.contains(&t.name), trust_hints: true });
        }
    }
    out
}

/// Whether a call must wait for the user. Runs without asking only when the user allowed the
/// tool, or when it stays on the PC and only reads: a local catalog server whose tool says it is
/// read-only, or a local read-only catalog server whose tool does not say it writes. Servers that
/// run code, and custom servers (whose hints nobody checked), always ask.
pub fn needs_approval(b: &ToolBinding) -> bool {
    if b.allowed {
        return false;
    }
    if b.network != Network::Local || b.risk == Risk::Execute || !b.trust_hints {
        return true;
    }
    let h = &b.tool.hints;
    if h.destructive == Some(true) || h.open_world == Some(true) {
        return true;
    }
    if h.read_only == Some(true) {
        return false;
    }
    !(b.risk == Risk::Read && h.read_only != Some(false))
}

/// The `tools` array for an OpenAI chat request.
/// JSON Schema keywords that cost a model tokens and tell it nothing it needs to call a tool:
/// meta ids, comments, examples and display titles. Names, types, enums, required fields and
/// descriptions stay.
const SCHEMA_NOISE: [&str; 5] = ["$schema", "$id", "$comment", "examples", "title"];

/// A tool's input schema without `SCHEMA_NOISE`, at every schema position (never inside a
/// `properties` map, where a key is a parameter name: a parameter called `title` stays).
pub fn compact_schema(schema: &Value) -> Value {
    let Some(obj) = schema.as_object() else { return schema.clone() };
    let mut out = serde_json::Map::new();
    for (k, v) in obj {
        if SCHEMA_NOISE.contains(&k.as_str()) {
            continue;
        }
        let v = match k.as_str() {
            "properties" | "$defs" | "definitions" | "patternProperties" => match v.as_object() {
                Some(m) => Value::Object(m.iter().map(|(name, s)| (name.clone(), compact_schema(s))).collect()),
                None => v.clone(),
            },
            "items" | "additionalProperties" | "not" | "if" | "then" | "else" | "contains" => compact_schema(v),
            "anyOf" | "oneOf" | "allOf" | "prefixItems" => match v.as_array() {
                Some(a) => Value::Array(a.iter().map(compact_schema).collect()),
                None => v.clone(),
            },
            _ => v.clone(),
        };
        out.insert(k.clone(), v);
    }
    Value::Object(out)
}

pub fn openai_tools(bindings: &[ToolBinding]) -> Vec<Value> {
    bindings
        .iter()
        .map(|b| {
            let mut params = compact_schema(&b.tool.input_schema);
            if !params.is_object() || params.get("type").is_none() {
                params = json!({"type": "object", "properties": {}});
            }
            let desc = b.tool.description.clone().unwrap_or_else(|| b.tool.title.clone().unwrap_or_default());
            json!({"type": "function", "function": {"name": b.function, "description": desc.chars().take(1024).collect::<String>(), "parameters": params}})
        })
        .collect()
}

/// A model that answers one chat turn. The reply is the assistant message (`content`,
/// `tool_calls`, optionally `reasoning_content`).
pub trait ChatBackend {
    fn complete(&self, messages: &[Value], tools: &[Value]) -> impl Future<Output = Result<Value>> + Send;
}

/// Runs one tool on one server.
pub trait ToolRunner {
    fn run(&self, server: &str, tool: &str, arguments: Value) -> impl Future<Output = Result<ToolOutput>> + Send;
}

/// Asks the user. `false` (or never answering) denies the call.
pub trait Approver {
    fn approve(&self, call: &CallView) -> impl Future<Output = bool> + Send;
}

/// A tool call as the UI shows it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CallView {
    /// The model's tool call id.
    pub id: String,
    pub step: u32,
    pub server: String,
    pub tool: String,
    pub arguments: Value,
    pub risk: Risk,
    pub network: Network,
    pub needs_approval: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LoopEvent {
    /// Text from the model in this step (may come with tool calls).
    Assistant { step: u32, content: String, reasoning: String },
    /// A call the model asked for, before it runs or waits for approval.
    Call { call: CallView },
    /// The user's (or the policy's) decision.
    Decision { id: String, approved: bool, automatic: bool },
    Result { id: String, ok: bool, text: String, seconds: f64 },
    Finished { steps: u32, reason: StopReason },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    /// The model answered without asking for a tool.
    Answered,
    MaxSteps,
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LoopOptions {
    pub max_steps: u32,
    /// Longest tool result fed back to the model (characters); the rest is cut with a note.
    pub max_result_chars: usize,
    /// Require approval for every MCP call, including named exceptions. Always set for
    /// off-device models, since they receive the results.
    #[serde(default)]
    pub approve_all: bool,
    /// The model's context in tokens, when known: tool results are cut to about a quarter of it,
    /// and the oldest results (then the oldest messages) are dropped before a step that would
    /// not fit with the tool descriptions and `reply_tokens`.
    #[serde(default)]
    pub context_tokens: Option<u64>,
    /// Tokens kept free for the model's reply (its max tokens).
    #[serde(default)]
    pub reply_tokens: u64,
    /// With more than `loadout::LOADOUT_THRESHOLD` tools, send only the ones the step needs
    /// and let the model load more (`loadout`).
    #[serde(default = "yes")]
    pub loadout: bool,
    /// Start from a loadout whatever the size of the tool list (the tool check's loadout pass).
    #[serde(default)]
    pub force_loadout: bool,
    /// Skills the model may load by name during the run (`anvil__use_skill`).
    #[serde(default)]
    pub skills: Vec<SkillOffer>,
}

impl Default for LoopOptions {
    fn default() -> Self {
        LoopOptions { max_steps: 8, max_result_chars: 16_000, approve_all: false, context_tokens: None, reply_tokens: 0, loadout: true, force_loadout: false, skills: vec![] }
    }
}

/// About four characters per token: a planning estimate, not the engine's tokenizer (the Chat
/// page uses the same rule).
pub fn estimate_tokens(v: &Value) -> u64 {
    let chars = match v {
        Value::String(s) => s.chars().count(),
        other => other.to_string().chars().count(),
    };
    (chars as u64).div_ceil(4) + 4
}

/// What a tool result is replaced with when it no longer fits.
pub const DROPPED_RESULT: &str = "[result dropped to fit the context]";

/// Make `messages` fit in `budget` tokens: first replace the oldest tool results (all but the
/// newest) with `DROPPED_RESULT`, then drop the oldest messages after the system prompt, then the
/// oldest tool steps of the current turn. The last user message (what the model is working on)
/// and the last step always stay. Returns how many results and messages it removed.
pub fn fit_messages(messages: &mut Vec<Value>, budget: u64) -> (usize, usize) {
    let total = |m: &[Value]| m.iter().map(estimate_tokens).sum::<u64>();
    let mut results = 0;
    let tool_idx: Vec<usize> = messages.iter().enumerate().filter(|(_, m)| m["role"] == "tool").map(|(i, _)| i).collect();
    for i in tool_idx.iter().take(tool_idx.len().saturating_sub(1)) {
        if total(messages) <= budget {
            break;
        }
        if messages[*i]["content"] != DROPPED_RESULT {
            messages[*i]["content"] = json!(DROPPED_RESULT);
            results += 1;
        }
    }
    let mut dropped = 0;
    let first = usize::from(messages.first().is_some_and(|m| m["role"] == "system"));
    let task_first = |m: &[Value]| m.iter().rposition(|m| m["role"] == "user") == Some(first);
    while total(messages) > budget && messages.len() > first + 1 && !task_first(messages) {
        messages.remove(first);
        dropped += 1;
        // A tool result without the call before it, or an assistant first, confuses templates.
        while messages.len() > first + 1 && messages[first]["role"] != "user" {
            messages.remove(first);
            dropped += 1;
        }
    }
    if task_first(messages) {
        // A long run of tool steps on one task: a step is the assistant's calls and their results.
        while total(messages) > budget {
            let Some(next) = (first + 2..messages.len()).find(|i| messages[*i]["role"] == "assistant") else { break };
            messages.drain(first + 1..next);
            dropped += next - first - 1;
        }
    }
    (results, dropped)
}

/// llama-server answers with an error when a reply ends in the middle of a tool call (it hit the
/// reply limit or the end of the context); other engines hand the broken call over as it is.
pub fn is_cut_call_error(e: &Error) -> bool {
    e.to_string().to_lowercase().contains("failed to parse tool call")
}

/// Sent with the next request after such a reply, and never kept in the conversation.
const CUT_CALL_NOTE: &str = "Your last tool call was cut off before it was complete, so it did not run. Make it again with less text.";
/// Cut replies in a row before the run gives up.
const MAX_CUT_CALLS: u32 = 3;

/// An engine error that says the prompt did not fit (llama-server, LM Studio, Ollama, vLLM).
pub fn is_context_error(e: &Error) -> bool {
    let m = e.to_string().to_lowercase();
    m.contains("context") && (m.contains("exceed") || m.contains("too long") || m.contains("length") || m.contains("size") || m.contains("overflow"))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LoopOutcome {
    /// The whole conversation, including tool calls and results (OpenAI message format).
    pub messages: Vec<Value>,
    pub answer: String,
    pub steps: u32,
    pub reason: StopReason,
    /// The messages this run added: the model's tool-call turns, the tool results (already cut
    /// to size) and the final answer. A chat stores them with the reply and sends them again on
    /// the next message, so the model still knows what its tools returned.
    #[serde(default)]
    pub turns: Vec<Value>,
    /// Estimated tokens of the tool descriptions sent with every step.
    #[serde(default)]
    pub tool_tokens: u64,
    /// Tool descriptions sent on the first step when every tool would have been sent in full.
    /// Larger than `tool_tokens` when a loadout or the skill list saved tokens.
    #[serde(default)]
    pub full_tool_tokens: u64,
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let kept: String = text.chars().take(max).collect();
    format!("{kept}\n[cut: the result was longer than {max} characters]")
}

/// One model call, or `None` when Stop is pressed first (the request is dropped).
async fn complete_or_cancel<B: ChatBackend>(backend: &B, messages: &[Value], tools: &[Value], cancel: &AtomicBool) -> Option<Result<Value>> {
    tokio::select! {
        r = backend.complete(messages, tools) => Some(r),
        _ = crate::chat::cancelled(cancel) => None,
    }
}

/// Run the loop. `messages` is the conversation so far (OpenAI format, ending with the user turn).
/// What the first step of a run will send, for the status line.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LoadoutPreview {
    /// Tools sent with their full descriptions.
    pub tools_in_full: usize,
    pub sent_tokens: u64,
    /// Every tool in full, and every offered skill's whole procedure.
    pub full_tokens: u64,
}

pub fn loadout_preview(bindings: &[ToolBinding], messages: &[Value], use_loadout: bool, skills: &[SkillOffer]) -> LoadoutPreview {
    let active = loadout::initial_loadout(bindings, &loadout::last_user_text(messages), use_loadout);
    let tokens_of = |t: &[Value]| t.iter().map(estimate_tokens).sum::<u64>();
    LoadoutPreview {
        tools_in_full: active.as_ref().map_or(bindings.len(), |a| a.len()),
        sent_tokens: tokens_of(&loadout::step_tools(bindings, active.as_ref(), skills)),
        full_tokens: tokens_of(&openai_tools(bindings)) + skills.iter().map(|s| (s.prompt.chars().count() as u64).div_ceil(4)).sum::<u64>(),
    }
}

pub async fn run_loop<B: ChatBackend, T: ToolRunner, A: Approver>(
    backend: &B,
    runner: &T,
    approver: &A,
    bindings: &[ToolBinding],
    mut messages: Vec<Value>,
    opts: &LoopOptions,
    cancel: &AtomicBool,
    mut on_event: impl FnMut(LoopEvent),
) -> Result<LoopOutcome> {
    let use_loadout = opts.force_loadout || (opts.loadout && loadout::worth_it(bindings, opts.context_tokens));
    let mut active = loadout::initial_loadout(bindings, &loadout::last_user_text(&messages), use_loadout);
    let tokens_of = |t: &[Value]| t.iter().map(estimate_tokens).sum::<u64>();
    let preview = loadout_preview(bindings, &messages, use_loadout, &opts.skills);
    let (tool_tokens, full_tool_tokens) = (preview.sent_tokens, preview.full_tokens);
    // About a quarter of the context per result (4 characters a token).
    let max_result_chars = match opts.context_tokens {
        Some(ctx) => opts.max_result_chars.min((ctx as usize).max(2000)),
        None => opts.max_result_chars,
    };
    let mut step = 0u32;
    let mut cut_calls = 0u32;
    let mut turns: Vec<Value> = vec![];
    // Some backends repeat an id in one run. A late decision for the first call
    // must not authorize the second, even if the model supplied the same id.
    let mut event_ids = std::collections::HashSet::new();
    let finish = |messages: Vec<Value>, turns: Vec<Value>, answer: String, steps: u32, reason: StopReason, on_event: &mut dyn FnMut(LoopEvent)| {
        on_event(LoopEvent::Finished { steps, reason });
        Ok(LoopOutcome { messages, answer, steps, reason, turns, tool_tokens, full_tool_tokens })
    };
    loop {
        if cancel.load(Ordering::Relaxed) {
            return finish(messages, std::mem::take(&mut turns), String::new(), step, StopReason::Cancelled, &mut on_event);
        }
        if step >= opts.max_steps {
            return finish(messages, std::mem::take(&mut turns), String::new(), step, StopReason::MaxSteps, &mut on_event);
        }
        step += 1;
        let tools = loadout::step_tools(bindings, active.as_ref(), &opts.skills);
        let budget = opts.context_tokens.map(|ctx| ctx.saturating_sub(opts.reply_tokens).saturating_sub(tokens_of(&tools)));
        if let Some(b) = budget {
            fit_messages(&mut messages, b);
        }
        // Stop also ends a model call in progress (dropping the request closes the connection).
        let mut reply = if cut_calls > 0 {
            let mut with_note = messages.clone();
            with_note.push(json!({"role": "user", "content": CUT_CALL_NOTE}));
            complete_or_cancel(backend, &with_note, &tools, cancel).await
        } else {
            complete_or_cancel(backend, &messages, &tools, cancel).await
        };
        // The prompt did not fit after all: drop more and try once again.
        if let (Some(Err(e)), Some(b)) = (&reply, budget) {
            if is_context_error(e) {
                fit_messages(&mut messages, b / 2);
                reply = complete_or_cancel(backend, &messages, &tools, cancel).await;
            }
        }
        let Some(reply) = reply else {
            return finish(messages, std::mem::take(&mut turns), String::new(), step, StopReason::Cancelled, &mut on_event);
        };
        if matches!(&reply, Err(e) if is_cut_call_error(e)) && cut_calls + 1 < MAX_CUT_CALLS {
            cut_calls += 1;
            continue;
        }
        let reply = reply?;
        cut_calls = 0;
        let (content, inline_think) = crate::chat::split_think(reply["content"].as_str().unwrap_or(""));
        let reasoning = reply["reasoning_content"].as_str().or_else(|| reply["reasoning"].as_str()).unwrap_or("").to_string() + &inline_think;
        let calls: Vec<Value> = reply["tool_calls"].as_array().cloned().unwrap_or_default();
        on_event(LoopEvent::Assistant { step, content: content.clone(), reasoning });
        let mut assistant = json!({"role": "assistant", "content": content});
        if !calls.is_empty() {
            assistant["tool_calls"] = Value::Array(calls.clone());
        }
        turns.push(assistant.clone());
        messages.push(assistant);
        if calls.is_empty() {
            return finish(messages, std::mem::take(&mut turns), content, step, StopReason::Answered, &mut on_event);
        }
        for (i, call) in calls.iter().enumerate() {
            let model_id = call["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("call_{step}_{i}"));
            let mut id = model_id.clone();
            while !event_ids.insert(id.clone()) {
                id = format!("call_{}", uuid::Uuid::new_v4().simple());
            }
            let function = call["function"]["name"].as_str().unwrap_or("");
            let raw_args = &call["function"]["arguments"];
            let reply_text = if cancel.load(Ordering::Relaxed) {
                "Cancelled by the user before this call ran.".to_string()
            } else if function == loadout::FIND_TOOLS || function == loadout::USE_SKILL {
                // Anvil's own tools: they only change what the model sees, so they never ask.
                let args = match raw_args {
                    Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({"names": s})),
                    other => other.clone(),
                };
                let view = CallView { id: id.clone(), step, server: "anvil".into(), tool: function.trim_start_matches("anvil__").into(), arguments: args.clone(), risk: Risk::Read, network: Network::Local, needs_approval: false };
                on_event(LoopEvent::Call { call: view });
                on_event(LoopEvent::Decision { id: id.clone(), approved: true, automatic: true });
                let text = if function == loadout::USE_SKILL {
                    loadout::skill_text(&opts.skills, &args)
                } else if let Some(set) = active.as_mut() {
                    loadout::load_tools(bindings, set, &args)
                } else {
                    "Every tool is already available; call it directly.".to_string()
                };
                on_event(LoopEvent::Result { id: id.clone(), ok: true, text: text.clone(), seconds: 0.0 });
                text
            } else if let Some(b) = bindings.iter().find(|b| b.function == function) {
                // A tool the model knew without loading it first: keep it for the next steps.
                if let Some(set) = active.as_mut() {
                    set.insert(b.function.clone());
                }
                let parsed: std::result::Result<Value, String> = match raw_args {
                    Value::String(s) if s.trim().is_empty() => Ok(json!({})),
                    Value::String(s) => serde_json::from_str(s).map_err(|e| e.to_string()),
                    Value::Null => Ok(json!({})),
                    other => Ok(other.clone()),
                };
                let view = CallView {
                    id: id.clone(),
                    step,
                    server: b.server.clone(),
                    tool: b.tool.name.clone(),
                    arguments: parsed.clone().unwrap_or_else(|_| raw_args.clone()),
                    risk: b.risk,
                    network: b.network,
                    needs_approval: opts.approve_all || needs_approval(b),
                };
                on_event(LoopEvent::Call { call: view.clone() });
                match parsed {
                    Err(e) => {
                        let text = format!("The arguments were not valid JSON ({e}). Call the tool again with a JSON object.");
                        on_event(LoopEvent::Result { id: id.clone(), ok: false, text: text.clone(), seconds: 0.0 });
                        text
                    }
                    Ok(args) => {
                        let approved = if view.needs_approval {
                            tokio::select! {
                                biased;
                                _ = crate::chat::cancelled(cancel) => false,
                                allowed = approver.approve(&view) => allowed,
                            }
                        } else { true } && !cancel.load(Ordering::Relaxed);
                        on_event(LoopEvent::Decision { id: id.clone(), approved, automatic: !view.needs_approval });
                        if !approved {
                            let text = "The user denied this tool call. Do not retry it; continue without it or ask the user.".to_string();
                            on_event(LoopEvent::Result { id: id.clone(), ok: false, text: text.clone(), seconds: 0.0 });
                            text
                        } else {
                            let started = std::time::Instant::now();
                            let run = tokio::select! {
                                r = runner.run(&b.server, &b.tool.name, args) => r,
                                _ = crate::chat::cancelled(cancel) => Err(Error::Other("stopped by the user".into())),
                            };
                            let (ok, text) = match run {
                                Ok(out) => (!out.is_error, cut(&out.text, max_result_chars)),
                                Err(e) => (false, format!("The tool failed: {e}")),
                            };
                            on_event(LoopEvent::Result { id: id.clone(), ok, text: text.clone(), seconds: started.elapsed().as_secs_f64() });
                            if ok { text } else if text.starts_with("The tool failed") { text } else { format!("Tool error: {text}") }
                        }
                    }
                }
            } else {
                let text = format!("There is no tool named {function}. Use one of the tools listed.");
                on_event(LoopEvent::Result { id: id.clone(), ok: false, text: text.clone(), seconds: 0.0 });
                text
            };
            let result = json!({"role": "tool", "tool_call_id": model_id, "content": reply_text});
            turns.push(result.clone());
            messages.push(result);
        }
    }
}

/// `ChatBackend` for an OpenAI-compatible server (`/v1/chat/completions`, not streamed).
pub struct OpenAiBackend {
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    /// Merged into every request (thinking switch, temperature).
    pub overrides: Value,
    pub max_tokens: u32,
    pub client: reqwest::Client,
    /// A hosted API: engine-only fields are left out, a refused parameter is dropped and a busy
    /// answer is tried again.
    pub hosted: bool,
    /// Counts tokens, and stops at the run's spending limit.
    pub meter: Option<std::sync::Arc<crate::bench::cost::Meter>>,
}

/// Times a hosted API that answers "too many requests" or "overloaded" is asked again.
const BUSY_RETRIES: u32 = 4;
/// Longest single wait for a busy API, whatever it asks for.
const BUSY_WAIT_MAX: f64 = 30.0;

/// Seconds to wait before asking a busy API again: what it says, else 2, 4, 8, 16.
fn busy_wait(retry_after: Option<&str>, tries: u32) -> f64 {
    retry_after.and_then(|s| s.trim().parse::<f64>().ok()).filter(|s| s.is_finite() && *s >= 0.0).unwrap_or(f64::from(2u32 << tries.min(4))).min(BUSY_WAIT_MAX)
}

impl OpenAiBackend {
    pub fn new(base_url: &str, model: &str, api_key: Option<String>, overrides: Value, max_tokens: u32) -> Result<Self> {
        // An idle limit, not a total one: a long answer is never cut, a dead server is.
        let client = reqwest::Client::builder().read_timeout(Duration::from_secs(1800)).no_proxy().build()?;
        Ok(OpenAiBackend { base_url: base_url.trim_end_matches('/').trim_end_matches("/v1").to_string(), model: model.into(), api_key, overrides, max_tokens, client, hosted: false, meter: None })
    }
}

/// The request body for one turn.
pub fn request_body(model: &str, messages: &[Value], tools: &[Value], overrides: &Value, max_tokens: u32) -> Value {
    let mut body = json!({"model": model, "messages": messages, "max_tokens": max_tokens, "stream": false});
    if !tools.is_empty() {
        body["tools"] = Value::Array(tools.to_vec());
        body["tool_choice"] = json!("auto");
    }
    if let (Some(b), Some(o)) = (body.as_object_mut(), overrides.as_object()) {
        for (k, v) in o {
            b.insert(k.clone(), v.clone());
        }
    }
    body
}

impl ChatBackend for OpenAiBackend {
    fn complete(&self, messages: &[Value], tools: &[Value]) -> impl Future<Output = Result<Value>> + Send {
        let mut body = request_body(&self.model, messages, tools, &self.overrides, self.max_tokens);
        crate::engines::magnitude::fit_body(&self.base_url, &mut body);
        if self.hosted {
            body = crate::bench::runner::hosted_body(body);
        }
        let url = format!("{}/v1/chat/completions", self.base_url);
        async move {
            let key = self.api_key.as_deref().filter(|k| !k.is_empty());
            let meter = self.meter.as_deref();
            let (mut busy, mut dropped) = (0, 0);
            let text = loop {
                if let Some(m) = meter {
                    m.allow()?;
                    m.sent();
                }
                let mut req = self.client.post(&url).json(&body);
                if let Some(k) = key {
                    req = req.bearer_auth(k);
                }
                let resp = req.send().await?;
                let status = resp.status();
                let retry_after = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(String::from);
                let text = resp.text().await?;
                if let Some(m) = meter {
                    m.answered();
                }
                if status.is_success() {
                    break text;
                }
                if self.hosted && matches!(status.as_u16(), 429 | 503 | 529) && busy < BUSY_RETRIES {
                    let wait = busy_wait(retry_after.as_deref(), busy);
                    busy += 1;
                    tokio::time::sleep(Duration::from_secs_f64(wait)).await;
                    if let Some(m) = meter {
                        m.waited(wait);
                    }
                    continue;
                }
                // Nothing was generated for a refused parameter, so asking again costs nothing.
                if self.hosted && status.as_u16() == 400 && dropped < 4 {
                    if let Some(b) = crate::bench::runner::without_rejected(&body, &text) {
                        dropped += 1;
                        body = b;
                        continue;
                    }
                }
                // Some servers repeat the key in the error, and this text can end up in a result.
                let text = match key {
                    Some(k) => text.replace(k, "[key]"),
                    None => text,
                };
                return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
            };
            let v: Value = serde_json::from_str(&text)?;
            if let Some(m) = meter {
                m.reply(&v);
            }
            if let Some(m) = v["error"]["message"].as_str() {
                return Err(Error::Http(m.to_string()));
            }
            v["choices"][0]["message"].as_object().map(|m| Value::Object(m.clone())).ok_or_else(|| Error::Parse("the reply has no message".into()))
        }
    }
}

/// `ToolRunner` over started MCP sessions.
pub struct SessionRunner<'a> {
    pub sessions: &'a Sessions,
    pub timeout: Duration,
}

impl ToolRunner for SessionRunner<'_> {
    fn run(&self, server: &str, tool: &str, arguments: Value) -> impl Future<Output = Result<ToolOutput>> + Send {
        let session = self.sessions.by_id.get(server);
        let timeout = self.timeout;
        let (server, tool) = (server.to_string(), tool.to_string());
        async move {
            let s = session.ok_or_else(|| Error::Invalid(format!("{server} is not running")))?;
            match tokio::time::timeout(timeout, s.call_tool(&tool, arguments)).await {
                Ok(r) => r,
                Err(_) => Err(Error::Other(format!("{tool} did not finish within {} s", timeout.as_secs()))),
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Does the model call tools? Asked of the engine before a chat turns tools on.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolSupport {
    /// `Some(true)`: the engine says the model calls tools. `Some(false)`: it says it does not.
    /// `None`: nothing says either way.
    pub supported: Option<bool>,
    /// One sentence for the UI.
    pub note: String,
}

/// LM Studio `GET /api/v0/models/{id}`: `capabilities` lists "tool_use".
pub fn parse_lmstudio_tools(body: &str) -> Option<bool> {
    let v: Value = serde_json::from_str(body).ok()?;
    v["capabilities"].as_array().map(|c| c.iter().any(|x| x.as_str() == Some("tool_use")))
}

/// Ollama `POST /api/show`: `capabilities` lists "tools".
pub fn parse_ollama_tools(body: &str) -> Option<bool> {
    let v: Value = serde_json::from_str(body).ok()?;
    v["capabilities"].as_array().map(|c| c.iter().any(|x| x.as_str() == Some("tools")))
}

/// llama-server `GET /props`: `chat_template_caps.supports_tool_calls` (needs `--jinja`).
pub fn parse_llamacpp_tools(body: &str) -> Option<bool> {
    let v: Value = serde_json::from_str(body).ok()?;
    let caps = &v["chat_template_caps"];
    caps["supports_tool_calls"].as_bool().or_else(|| caps["supports_tools"].as_bool())
}

/// Engines whose OpenAI API is not documented to take `tools`.
fn no_tools_api(engine: &str) -> bool {
    matches!(engine, "gpt4all")
}

pub fn support_note(engine: &str, supported: Option<bool>) -> String {
    match supported {
        Some(true) => "The engine reports that this model calls tools.".into(),
        Some(false) if engine == "llamacpp" || engine == "llamaswap" || engine == "llamafile" => {
            "llama-server reports that this model's chat template has no tool calls. Start it with --jinja and a template that supports tools, or pick another model.".into()
        }
        Some(false) => "The engine reports that this model does not call tools. Tool calls will not happen; pick a model trained for tool use (Qwen3, Llama 3.1+, Mistral Small, gpt-oss).".into(),
        None if no_tools_api(engine) => "This engine's API does not document tool calls; they will probably be ignored.".into(),
        None => "Anvil cannot tell whether this model calls tools. If it answers without using them, pick a model trained for tool use.".into(),
    }
}

/// Ask the engine whether `model` calls tools. Only talks to `base_url` (3 seconds at most).
pub async fn tool_support(base_url: &str, engine: &str, model: &str) -> ToolSupport {
    let base = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let supported = match reqwest::Client::builder().timeout(Duration::from_secs(3)).no_proxy().build() {
        Ok(client) => {
            let get = |req: reqwest::RequestBuilder| async move {
                let r = req.send().await.ok()?;
                if !r.status().is_success() {
                    return None;
                }
                r.text().await.ok()
            };
            match engine {
                "lmstudio" => get(client.get(format!("{base}/api/v0/models/{model}"))).await.and_then(|b| parse_lmstudio_tools(&b)),
                "ollama" => get(client.post(format!("{base}/api/show")).json(&json!({ "model": model }))).await.and_then(|b| parse_ollama_tools(&b)),
                "llamacpp" | "llamafile" => match get(client.get(format!("{base}/props"))).await {
                    // A llama.cpp router: ask about this model without loading it.
                    Some(b) if crate::engines::router::is_router_props(&b) => {
                        get(client.get(crate::engines::router::model_url(base, "props", model))).await.and_then(|b| parse_llamacpp_tools(&b))
                    }
                    b => b.and_then(|b| parse_llamacpp_tools(&b)),
                },
                "llamaswap" => get(client.get(format!("{base}/upstream/{model}/props"))).await.and_then(|b| parse_llamacpp_tools(&b)),
                _ => None,
            }
        }
        Err(_) => None,
    };
    let supported = if supported.is_none() && no_tools_api(engine) { Some(false) } else { supported };
    ToolSupport { supported, note: support_note(engine, supported) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::mcp::{McpSession, ToolHints};

    #[test]
    fn compact_schema_drops_noise_but_keeps_parameters() {
        let schema = json!({
            "$schema": "http://json-schema.org/draft-07/schema#",
            "title": "FetchArgs",
            "type": "object",
            "properties": {
                "title": {"type": "string", "title": "Title", "description": "Page title", "examples": ["Home"]},
                "urls": {"type": "array", "items": {"type": "string", "title": "Url", "format": "uri"}},
                "mode": {"anyOf": [{"type": "string", "enum": ["a", "b"], "title": "A or B"}, {"type": "null"}]}
            },
            "required": ["urls"],
            "additionalProperties": false
        });
        let c = compact_schema(&schema);
        assert_eq!(c, json!({
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Page title"},
                "urls": {"type": "array", "items": {"type": "string", "format": "uri"}},
                "mode": {"anyOf": [{"type": "string", "enum": ["a", "b"]}, {"type": "null"}]}
            },
            "required": ["urls"],
            "additionalProperties": false
        }));
        assert!(c.to_string().len() < schema.to_string().len() * 3 / 4);
        assert_eq!(compact_schema(&json!(true)), json!(true));
    }
    use std::sync::Mutex;

    fn tool(name: &str, hints: ToolHints) -> McpTool {
        McpTool { name: name.into(), title: None, description: Some(format!("{name} tool")), input_schema: json!({"type": "object", "properties": {"a": {"type": "number"}}}), hints }
    }

    fn binding(server: &str, t: McpTool, risk: Risk, network: Network) -> ToolBinding {
        bind(&[(server.into(), risk, network, vec![], vec![t])]).remove(0)
    }

    #[test]
    fn remote_model_checks_the_endpoint_tags_and_engine_metadata() {
        let local = "http://127.0.0.1:1234";
        assert!(!remote_model(local, "normal", false));
        assert!(remote_model(local, "model:cloud", false));
        assert!(remote_model("http://[::1]", "model-CLOUD", false));
        assert!(remote_model(local, "normal", true));
        assert!(remote_model("https://remote.example", "normal", false));
        assert!(remote_model("invalid", "normal", false));
    }

    #[test]
    fn approval_policy() {
        let ro = ToolHints { read_only: Some(true), ..Default::default() };
        let writes = ToolHints { read_only: Some(false), ..Default::default() };
        // Local read-only tool on a server that can write: runs.
        assert!(!needs_approval(&binding("filesystem", tool("read_file", ro.clone()), Risk::Write, Network::Local)));
        // A write on the same server: asks.
        assert!(needs_approval(&binding("filesystem", tool("write_file", writes.clone()), Risk::Write, Network::Local)));
        // No hints on a write server: asks.
        assert!(needs_approval(&binding("git", tool("git_commit", ToolHints::default()), Risk::Write, Network::Local)));
        // Read-only local server without hints (time): runs.
        assert!(!needs_approval(&binding("time", tool("get_current_time", ToolHints::default()), Risk::Read, Network::Local)));
        // ...unless the tool itself says it writes.
        assert!(needs_approval(&binding("time", tool("set", writes), Risk::Read, Network::Local)));
        // Anything reaching the internet asks, even when read-only.
        assert!(needs_approval(&binding("fetch", tool("fetch", ro.clone()), Risk::Browse, Network::Internet)));
        assert!(needs_approval(&binding("context7", tool("docs", ro), Risk::Read, Network::Cloud)));
        // Code execution asks.
        assert!(needs_approval(&binding("sandbox", tool("run_js", ToolHints::default()), Risk::Execute, Network::Local)));
        // The user's allow list wins.
        let mut b = binding("fetch", tool("fetch", ToolHints::default()), Risk::Browse, Network::Internet);
        b.allowed = true;
        assert!(!needs_approval(&b));
        // A code-running server asks even when its tool says it only reads.
        let ro = ToolHints { read_only: Some(true), ..Default::default() };
        assert!(needs_approval(&binding("llm-sandbox", tool("list", ro.clone()), Risk::Execute, Network::Local)));
        // A custom server's hints are not trusted, even marked Local and Read.
        let mut custom = binding("mine", tool("read", ro), Risk::Read, Network::Local);
        custom.trust_hints = false;
        assert!(needs_approval(&custom));
        custom.allowed = true;
        assert!(!needs_approval(&custom));
    }

    #[test]
    fn loopback_endpoints() {
        for u in ["http://127.0.0.1:1234/v1", "http://localhost:8080", "http://[::1]:9931", "http://127.0.0.2"] {
            assert!(is_loopback_url(u), "{u}");
        }
        for u in ["https://api.example.com/v1", "http://192.168.1.20:1234", "http://localhost.evil.com", "not a url"] {
            assert!(!is_loopback_url(u), "{u}");
        }
    }

    #[test]
    fn function_names_are_unique_and_safe() {
        let long = "x".repeat(80);
        let b = bind(&[
            ("my server".into(), Risk::Read, Network::Local, vec!["a.b".into()], vec![tool("a.b", ToolHints::default()), tool(&long, ToolHints::default())]),
            ("my_server".into(), Risk::Read, Network::Local, vec![], vec![tool("a_b", ToolHints::default())]),
        ]);
        assert_eq!(b[0].function, "my_server__a_b");
        assert!(b[0].allowed);
        assert_eq!(b[1].function.len(), 64);
        assert_eq!(b[2].function, "my_server__a_b_2");
        let tools = openai_tools(&b);
        assert_eq!(tools[0]["type"], "function");
        assert_eq!(tools[0]["function"]["parameters"]["type"], "object");
    }

    #[test]
    fn request_body_carries_tools_and_overrides() {
        let body = request_body("m", &[json!({"role": "user", "content": "hi"})], &[json!({"type": "function"})], &json!({"chat_template_kwargs": {"enable_thinking": false}}), 512);
        assert_eq!(body["tool_choice"], "auto");
        assert_eq!(body["stream"], false);
        assert_eq!(body["chat_template_kwargs"]["enable_thinking"], false);
        let plain = request_body("m", &[], &[], &json!({}), 1);
        assert!(plain.get("tools").is_none());
    }

    /// Replies from a script, recording what it was sent.
    struct Scripted {
        replies: Mutex<Vec<Value>>,
        seen: Mutex<Vec<Vec<Value>>>,
        /// Tool names sent on each step.
        tools: Mutex<Vec<Vec<String>>>,
    }

    impl Scripted {
        fn new(replies: Vec<Value>) -> Self {
            Scripted { replies: Mutex::new(replies.into_iter().rev().collect()), seen: Mutex::new(vec![]), tools: Mutex::new(vec![]) }
        }
    }

    impl ChatBackend for Scripted {
        fn complete(&self, messages: &[Value], tools: &[Value]) -> impl Future<Output = Result<Value>> + Send {
            self.seen.lock().unwrap().push(messages.to_vec());
            self.tools.lock().unwrap().push(tools.iter().map(|t| t["function"]["name"].as_str().unwrap_or("").to_string()).collect());
            let r = self.replies.lock().unwrap().pop().unwrap_or_else(|| json!({"content": "done"}));
            async move { Ok(r) }
        }
    }

    struct Always(bool, Mutex<Vec<String>>);
    impl Approver for Always {
        fn approve(&self, call: &CallView) -> impl Future<Output = bool> + Send {
            self.1.lock().unwrap().push(call.tool.clone());
            let a = self.0;
            async move { a }
        }
    }

    fn call(id: &str, name: &str, args: &str) -> Value {
        json!({"id": id, "type": "function", "function": {"name": name, "arguments": args}})
    }

    async fn mock_sessions() -> (Sessions, Vec<ToolBinding>) {
        let (stream, _h) = crate::tools::mcp::tests::mock_server(false);
        let (r, w) = tokio::io::split(stream);
        let s = McpSession::connect(r, w).await.unwrap();
        let tools = s.list_tools().await.unwrap();
        let bindings = bind(&[("calc".into(), Risk::Write, Network::Local, vec![], tools)]);
        let mut sessions = Sessions::default();
        sessions.by_id.insert("calc".into(), s);
        (sessions, bindings)
    }

    #[tokio::test]
    async fn loop_runs_tools_through_mcp_and_feeds_results_back() {
        let (sessions, bindings) = mock_sessions().await;
        let backend = Scripted::new(vec![
            json!({"content": "", "tool_calls": [call("c1", "calc__add", "{\"a\": 2, \"b\": 40}"), call("c2", "calc__write_note", "{\"text\": \"x\"}")]}),
            json!({"content": "The sum is 42."}),
        ]);
        let approver = Always(true, Mutex::new(vec![]));
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(5) };
        let mut events = vec![];
        let out = run_loop(&backend, &runner, &approver, &bindings, vec![json!({"role": "user", "content": "add"})], &LoopOptions::default(), &AtomicBool::new(false), |e| events.push(e)).await.unwrap();
        assert_eq!(out.answer, "The sum is 42.");
        assert_eq!(out.reason, StopReason::Answered);
        // The new turns: the call, two results, the answer.
        assert_eq!(out.turns.len(), 4);
        assert_eq!(out.turns[1]["content"], "42");
        assert_eq!(out.turns[3]["content"], "The sum is 42.");
        assert_eq!(out.steps, 2);
        // add is read-only and local: no question. write_note writes: asked.
        assert_eq!(*approver.1.lock().unwrap(), vec!["write_note"]);
        let tool_msgs: Vec<&Value> = out.messages.iter().filter(|m| m["role"] == "tool").collect();
        assert_eq!(tool_msgs[0]["tool_call_id"], "c1");
        assert_eq!(tool_msgs[0]["content"], "42");
        assert_eq!(tool_msgs[1]["content"], "saved");
        // The second request carried the results.
        let second = &backend.seen.lock().unwrap()[1];
        assert_eq!(second.last().unwrap()["content"], "saved");
        assert!(events.iter().any(|e| matches!(e, LoopEvent::Decision { id, approved: true, automatic: true } if id == "c1")));
        assert!(matches!(events.last(), Some(LoopEvent::Finished { reason: StopReason::Answered, .. })));
        sessions.close_all().await;
    }

    /// Answers every call with "ran <tool>".
    struct Echo;
    impl ToolRunner for Echo {
        fn run(&self, _server: &str, tool: &str, _arguments: Value) -> impl Future<Output = Result<ToolOutput>> + Send {
            let text = format!("ran {tool}");
            async move { Ok(ToolOutput { text, is_error: false, content: json!([]), structured: None }) }
        }
    }

    fn fake_bindings(n: usize) -> Vec<ToolBinding> {
        let mut tools: Vec<McpTool> = vec![McpTool { name: "git_log".into(), title: None, description: Some("Show the commit log of a repository.".into()), input_schema: json!({"type": "object"}), hints: ToolHints { read_only: Some(true), destructive: None, idempotent: None, open_world: Some(false) } }];
        for i in 1..n {
            tools.push(McpTool { name: format!("tool_{i}"), title: None, description: Some(format!("Unrelated thing {i}.")), input_schema: json!({"type": "object"}), hints: ToolHints { read_only: Some(true), destructive: None, idempotent: None, open_world: Some(false) } });
        }
        bind(&[("srv".into(), Risk::Read, Network::Local, vec![], tools)])
    }

    #[tokio::test]
    async fn a_large_tool_list_starts_small_and_loads_on_request() {
        let bindings = fake_bindings(20);
        let backend = Scripted::new(vec![
            json!({"content": "", "tool_calls": [call("c1", loadout::FIND_TOOLS, "{\"names\": [\"tool_7\"]}")]}),
            json!({"content": "", "tool_calls": [call("c2", "srv__tool_7", "{}"), call("c3", "srv__tool_9", "{}")]}),
            json!({"content": "Done."}),
        ]);
        let approver = Always(true, Mutex::new(vec![]));
        let mut events = vec![];
        let msgs = vec![json!({"role": "user", "content": "show the commit log"})];
        let forced = LoopOptions { force_loadout: true, ..Default::default() };
        let out = run_loop(&backend, &Echo, &approver, &bindings, msgs, &forced, &AtomicBool::new(false), |e| events.push(e)).await.unwrap();
        assert_eq!(out.answer, "Done.");
        let sent = backend.tools.lock().unwrap().clone();
        assert_eq!(sent[0], vec!["srv__git_log".to_string(), loadout::FIND_TOOLS.to_string()]);
        assert!(sent[1].contains(&"srv__tool_7".to_string()));
        // tool_9 was never loaded but exists: it runs, and stays for the next step.
        assert!(sent[2].contains(&"srv__tool_9".to_string()));
        let results: Vec<&str> = out.messages.iter().filter(|m| m["role"] == "tool").map(|m| m["content"].as_str().unwrap()).collect();
        assert_eq!(results, vec!["Loaded: srv__tool_7. Call them now.", "ran tool_7", "ran tool_9"]);
        assert!(out.tool_tokens * 2 < out.full_tool_tokens, "{} vs {}", out.tool_tokens, out.full_tool_tokens);
        // Anvil's own tool never asks.
        assert!(events.iter().any(|e| matches!(e, LoopEvent::Decision { id, automatic: true, .. } if id == "c1")));
        // Off: every tool, every step.
        let backend = Scripted::new(vec![json!({"content": "ok"})]);
        let opts = LoopOptions { loadout: false, ..Default::default() };
        run_loop(&backend, &Echo, &approver, &bindings, vec![], &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!(backend.tools.lock().unwrap()[0].len(), 20);
        // On by default, but 20 short tools in a big context are all sent.
        let backend = Scripted::new(vec![json!({"content": "ok"})]);
        let opts = LoopOptions { context_tokens: Some(32_768), ..Default::default() };
        run_loop(&backend, &Echo, &approver, &bindings, vec![], &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!(backend.tools.lock().unwrap()[0].len(), 20);
    }

    #[tokio::test]
    async fn skills_arrive_only_when_asked_for() {
        let bindings = fake_bindings(2);
        let skill = loadout::SkillOffer { id: "log".into(), name: "Summarize history".into(), description: "Read the log and summarize it.".into(), prompt: "1. Call git_log.\n2. Summarize.".into() };
        let backend = Scripted::new(vec![json!({"content": "", "tool_calls": [call("c1", loadout::USE_SKILL, "{\"name\": \"Summarize history\"}")]}), json!({"content": "Summary."})]);
        let approver = Always(true, Mutex::new(vec![]));
        let opts = LoopOptions { skills: vec![skill], ..Default::default() };
        let out = run_loop(&backend, &Echo, &approver, &bindings, vec![json!({"role": "user", "content": "x"})], &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        let first = &backend.seen.lock().unwrap()[0];
        assert!(!first.iter().any(|m| m.to_string().contains("Call git_log")), "the procedure is not in the prompt");
        let t = out.messages.iter().find(|m| m["role"] == "tool").unwrap();
        assert!(t["content"].as_str().unwrap().starts_with("Skill: Summarize history\n1. Call git_log."));
        assert!(approver.1.lock().unwrap().is_empty());
        // Every tool was already there: asking for more changes nothing.
        let backend = Scripted::new(vec![json!({"content": "", "tool_calls": [call("c1", loadout::FIND_TOOLS, "{\"names\": [\"x\"]}")]}), json!({"content": "ok"})]);
        let out = run_loop(&backend, &Echo, &approver, &bindings, vec![], &LoopOptions::default(), &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!(backend.tools.lock().unwrap()[1].len(), 2);
        assert!(out.messages.iter().any(|m| m["content"] == "Every tool is already available; call it directly."));
    }

    #[tokio::test]
    async fn denied_calls_do_not_run() {
        let (sessions, bindings) = mock_sessions().await;
        let backend = Scripted::new(vec![json!({"content": "", "tool_calls": [call("c1", "calc__write_note", "{}")]}), json!({"content": "ok"})]);
        let approver = Always(false, Mutex::new(vec![]));
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(5) };
        let out = run_loop(&backend, &runner, &approver, &bindings, vec![], &LoopOptions::default(), &AtomicBool::new(false), |_| {}).await.unwrap();
        let t = out.messages.iter().find(|m| m["role"] == "tool").unwrap();
        assert!(t["content"].as_str().unwrap().contains("denied"));
        sessions.close_all().await;
    }

    #[tokio::test]
    async fn bad_arguments_unknown_tools_and_max_steps() {
        let (sessions, bindings) = mock_sessions().await;
        let backend = Scripted::new(vec![
            json!({"content": "", "tool_calls": [call("c1", "calc__add", "{not json"), call("c2", "nope", "{}")]}),
            json!({"content": "", "tool_calls": [call("c3", "calc__add", "{\"a\":1,\"b\":1}")]}),
        ]);
        let approver = Always(true, Mutex::new(vec![]));
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(5) };
        let opts = LoopOptions { max_steps: 2, max_result_chars: 100, ..Default::default() };
        let out = run_loop(&backend, &runner, &approver, &bindings, vec![], &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        let tools: Vec<&str> = out.messages.iter().filter(|m| m["role"] == "tool").map(|m| m["content"].as_str().unwrap()).collect();
        assert!(tools[0].contains("not valid JSON"));
        assert!(tools[1].contains("no tool named nope"));
        assert_eq!(tools[2], "2");
        assert_eq!(out.reason, StopReason::MaxSteps);
        sessions.close_all().await;
    }

    #[test]
    fn trimming_a_long_task_keeps_the_task() {
        let mut m = vec![json!({"role": "system", "content": "s"}), json!({"role": "user", "content": "old"}), json!({"role": "assistant", "content": "x".repeat(400)}), json!({"role": "user", "content": "the task"})];
        for i in 0..4 {
            m.push(json!({"role": "assistant", "content": "", "tool_calls": [call(&format!("c{i}"), "write", &"y".repeat(4000))]}));
            m.push(json!({"role": "tool", "tool_call_id": format!("c{i}"), "content": "ok"}));
        }
        let (_, dropped) = fit_messages(&mut m, 2300);
        let roles: Vec<&str> = m.iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["system", "user", "assistant", "tool", "assistant", "tool"]);
        assert_eq!((m[1]["content"].as_str(), m[3]["tool_call_id"].as_str(), dropped), (Some("the task"), Some("c2"), 6));
        fit_messages(&mut m, 1);
        assert_eq!(m.len(), 4, "the task and the last step always stay");
    }

    /// Fails with llama-server's cut tool call error a number of times, then answers.
    struct Cut(Mutex<u32>, Mutex<Vec<String>>);
    impl ChatBackend for Cut {
        fn complete(&self, messages: &[Value], _tools: &[Value]) -> impl Future<Output = Result<Value>> + Send {
            self.1.lock().unwrap().push(messages.last().unwrap()["content"].to_string());
            let mut left = self.0.lock().unwrap();
            let r = if *left > 0 {
                *left -= 1;
                Err(Error::Http("HTTP 500 Internal Server Error: Failed to parse tool call arguments as JSON".into()))
            } else {
                Ok(json!({"content": "done"}))
            };
            async move { r }
        }
    }

    #[tokio::test]
    async fn a_tool_call_cut_in_the_middle_gets_another_try() {
        let sessions = Sessions::default();
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(1) };
        let approver = Always(true, Mutex::new(vec![]));
        let ask = vec![json!({"role": "user", "content": "go"})];
        let backend = Cut(Mutex::new(2), Mutex::new(vec![]));
        let out = run_loop(&backend, &runner, &approver, &[], ask.clone(), &LoopOptions::default(), &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!((out.answer.as_str(), out.steps, out.messages.len()), ("done", 3, 2), "the note is not kept");
        assert!(backend.1.lock().unwrap()[1].contains("cut off"));
        let backend = Cut(Mutex::new(9), Mutex::new(vec![]));
        let e = run_loop(&backend, &runner, &approver, &[], ask, &LoopOptions::default(), &AtomicBool::new(false), |_| {}).await.unwrap_err();
        assert!(is_cut_call_error(&e));
        assert_eq!(backend.1.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn cancel_stops_before_the_next_step() {
        let backend = Scripted::new(vec![]);
        let approver = Always(true, Mutex::new(vec![]));
        let sessions = Sessions::default();
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(1) };
        let out = run_loop(&backend, &runner, &approver, &[], vec![], &LoopOptions::default(), &AtomicBool::new(true), |_| {}).await.unwrap();
        assert_eq!(out.reason, StopReason::Cancelled);
        assert_eq!(out.steps, 0);
    }

    #[tokio::test]
    async fn remote_approval_overrides_local_exceptions_and_read_only_hints() {
        let mut write = binding("calc", tool("write", ToolHints::default()), Risk::Write, Network::Local);
        write.allowed = true;
        let read = binding("calc", tool("read", ToolHints::default()), Risk::Read, Network::Local);
        assert!(!needs_approval(&write));
        assert!(!needs_approval(&read));
        let backend = Scripted::new(vec![
            json!({"content": "", "tool_calls": [call("c1", "calc__write", "{}"), call("c2", "calc__read", "{}")]}),
            json!({"content": "ok"}),
        ]);
        let approver = Always(false, Mutex::new(vec![]));
        let opts = LoopOptions { approve_all: true, ..Default::default() };
        let mut events = vec![];
        let out = run_loop(&backend, &Echo, &approver, &[write, read], vec![], &opts, &AtomicBool::new(false), |e| events.push(e)).await.unwrap();
        assert_eq!(*approver.1.lock().unwrap(), vec!["write", "read"]);
        assert_eq!(events.iter().filter(|e| matches!(e, LoopEvent::Decision { approved: false, automatic: false, .. })).count(), 2);
        assert_eq!(out.messages.iter().filter(|m| m["role"] == "tool" && m["content"].as_str().unwrap().contains("denied")).count(), 2);
    }

    #[tokio::test]
    async fn remote_reused_call_ids_cannot_reuse_a_decision() {
        let backend = Scripted::new(vec![
            json!({"content":"", "tool_calls":[call("same", "calc__read", "{}")]}),
            json!({"content":"", "tool_calls":[call("same", "calc__read", "{}")]}),
            json!({"content":"ok"}),
        ]);
        let b = binding("calc", tool("read", ToolHints::default()), Risk::Read, Network::Local);
        let approver = Always(false, Mutex::new(vec![]));
        let opts = LoopOptions { approve_all: true, ..Default::default() };
        let mut ids = vec![];
        let out = run_loop(&backend, &Echo, &approver, &[b], vec![], &opts, &AtomicBool::new(false), |e| {
            if let LoopEvent::Call { call } = e { ids.push(call.id); }
        }).await.unwrap();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        assert_eq!(out.messages.iter().filter(|m| m["tool_call_id"] == "same").count(), 2);
    }

    #[tokio::test]
    async fn remote_cancel_during_approval_never_runs_a_call() {
        let backend = Scripted::new(vec![json!({"content":"", "tool_calls":[call("c1", "calc__read", "{}")]})]);
        let b = binding("calc", tool("read", ToolHints::default()), Risk::Read, Network::Local);
        let approver = Always(true, Mutex::new(vec![]));
        let opts = LoopOptions { approve_all: true, ..Default::default() };
        let cancel = AtomicBool::new(false);
        let out = run_loop(&backend, &Echo, &approver, &[b], vec![], &opts, &cancel, |e| {
            if matches!(e, LoopEvent::Call { .. }) { cancel.store(true, Ordering::Relaxed); }
        }).await.unwrap();
        assert_eq!(out.reason, StopReason::Cancelled);
        assert!(out.messages.iter().all(|m| m["content"] != "ran read"));
    }

    #[tokio::test]
    async fn a_remote_endpoint_asks_for_every_call() {
        let (sessions, bindings) = mock_sessions().await;
        let backend = Scripted::new(vec![json!({"content": "", "tool_calls": [call("c1", "calc__add", "{\"a\": 1, \"b\": 2}")]}), json!({"content": "3"})]);
        let approver = Always(true, Mutex::new(vec![]));
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(5) };
        let opts = LoopOptions { approve_all: true, ..Default::default() };
        run_loop(&backend, &runner, &approver, &bindings, vec![], &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!(*approver.1.lock().unwrap(), vec!["add"], "even a local read-only tool asks");
        sessions.close_all().await;
    }

    #[test]
    fn old_tool_results_and_messages_make_room() {
        let big = "x".repeat(4000);
        let mut m = vec![
            json!({"role": "system", "content": "sys"}),
            json!({"role": "user", "content": "read a"}),
            json!({"role": "assistant", "content": "", "tool_calls": []}),
            json!({"role": "tool", "tool_call_id": "1", "content": big}),
            json!({"role": "tool", "tool_call_id": "2", "content": big}),
        ];
        let (results, dropped) = fit_messages(&mut m, 1500);
        assert_eq!((results, dropped), (1, 0));
        assert_eq!(m[3]["content"], DROPPED_RESULT);
        assert_eq!(m[4]["content"], big.as_str(), "the newest result stays");
        // Still too big: older turns go; the system prompt, the question and its last step stay.
        m.splice(1..1, [json!({"role": "user", "content": "old"}), json!({"role": "assistant", "content": "older"})]);
        let (_, dropped) = fit_messages(&mut m, 500);
        assert_eq!(dropped, 2);
        assert_eq!((m[0]["role"].as_str(), m[1]["content"].as_str()), (Some("system"), Some("read a")));
        assert_eq!(m.last().unwrap()["tool_call_id"], "2");
        assert!(is_context_error(&Error::Http("HTTP 400: the request exceeds the available context size".into())));
        assert!(!is_context_error(&Error::Http("HTTP 500: boom".into())));
    }

    /// A model that never answers, like a long prefill.
    struct Never;
    impl ChatBackend for Never {
        fn complete(&self, _m: &[Value], _t: &[Value]) -> impl Future<Output = Result<Value>> + Send {
            std::future::pending()
        }
    }

    #[tokio::test]
    async fn stop_ends_a_model_call_in_progress() {
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            c2.store(true, Ordering::Relaxed);
        });
        let sessions = Sessions::default();
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(1) };
        let out = tokio::time::timeout(Duration::from_secs(5), run_loop(&Never, &runner, &Always(true, Mutex::new(vec![])), &[], vec![], &LoopOptions::default(), &cancel, |_| {}))
            .await
            .expect("Stop ends the wait")
            .unwrap();
        assert_eq!(out.reason, StopReason::Cancelled);
    }

    /// Refuses the first request as too long for the context, then answers.
    struct TooLongOnce(Mutex<Vec<usize>>);
    impl ChatBackend for TooLongOnce {
        fn complete(&self, m: &[Value], _t: &[Value]) -> impl Future<Output = Result<Value>> + Send {
            let mut seen = self.0.lock().unwrap();
            seen.push(m.len());
            let first = seen.len() == 1;
            async move {
                if first {
                    Err(Error::Http("HTTP 400: request (9000 tokens) exceeds the available context size (8192 tokens)".into()))
                } else {
                    Ok(json!({"content": "<think>short</think>fine"}))
                }
            }
        }
    }

    #[tokio::test]
    async fn a_context_error_trims_and_retries_once() {
        let sessions = Sessions::default();
        let runner = SessionRunner { sessions: &sessions, timeout: Duration::from_secs(1) };
        let backend = TooLongOnce(Mutex::new(vec![]));
        let history = vec![json!({"role": "user", "content": "x".repeat(4000)}), json!({"role": "assistant", "content": "y".repeat(4000)}), json!({"role": "user", "content": "now"})];
        let opts = LoopOptions { context_tokens: Some(4000), reply_tokens: 500, ..Default::default() };
        let out = run_loop(&backend, &runner, &Always(true, Mutex::new(vec![])), &[], history, &opts, &AtomicBool::new(false), |_| {}).await.unwrap();
        assert_eq!(out.answer, "fine", "inline thinking is split off");
        let seen = backend.0.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[1] < seen[0], "the retry sent fewer messages: {seen:?}");
    }

    #[test]
    fn tool_support_parsers() {
        assert_eq!(parse_lmstudio_tools(r#"{"type":"llm","capabilities":["tool_use"]}"#), Some(true));
        assert_eq!(parse_lmstudio_tools(r#"{"type":"llm","capabilities":[]}"#), Some(false));
        assert_eq!(parse_lmstudio_tools(r#"{"type":"llm"}"#), None);
        assert_eq!(parse_ollama_tools(r#"{"capabilities":["completion","tools"]}"#), Some(true));
        assert_eq!(parse_ollama_tools(r#"{"capabilities":["completion"]}"#), Some(false));
        assert_eq!(parse_llamacpp_tools(r#"{"chat_template_caps":{"supports_tool_calls":true}}"#), Some(true));
        assert_eq!(parse_llamacpp_tools(r#"{"n_ctx":4096}"#), None);
        assert!(support_note("llamacpp", Some(false)).contains("--jinja"));
        assert!(support_note("strata", None).contains("cannot tell"));
    }

    #[test]
    fn long_results_are_cut() {
        assert_eq!(cut("abc", 5), "abc");
        assert!(cut("abcdef", 3).starts_with("abc\n[cut:"));
    }
}
