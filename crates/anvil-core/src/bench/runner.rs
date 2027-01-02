//! Run a suite against an OpenAI-compatible endpoint.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

use super::metrics::{self, RequestMetrics, RequestTrace};
use super::sse::{self, SseEvent};
use super::suite::{self, Scenario, Suite};
use super::{BenchResult, RESULT_SCHEMA, ScenarioResult, Validity};
use crate::engines::EngineKind;
use crate::hardware::HardwareSummary;
use crate::profiles::Profile;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RunConfig {
    /// Server root, without `/v1`.
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub suite: Suite,
    /// Merged into every request body (thinking switch, temperature).
    pub overrides: serde_json::Value,
    /// "off", "on" or "default", recorded in the result.
    pub thinking: String,
    pub engine: EngineKind,
    pub engine_version: Option<String>,
    pub profile: Option<Profile>,
    pub hardware: Option<HardwareSummary>,
    /// Send one unmeasured request first (loads the model, warms caches).
    pub warmup: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Progress {
    Warmup,
    Scenario { index: usize, total: usize, id: String },
    Request { scenario: String, done: u32, total: u32, metrics: Option<RequestMetrics>, error: Option<String> },
    Finished,
    /// A named part of a multi-part run started ("thinking off", "4 agents").
    Phase { index: usize, total: usize, label: String },
    /// One GPU reading, about once a second.
    Gpu { sample: super::gpu::GpuSample },
    /// One quality question was scored.
    Quality { done: u32, total: u32, id: String, passed: bool, error: Option<String> },
    /// One tool check task finished ("all" tools in full, or the "loadout").
    ToolCheck { done: u32, total: u32, id: String, mode: String, passed: bool, error: Option<String> },
    /// One code check attempt finished and its hidden tests ran.
    CodeCheck { done: u32, total: u32, id: String, title: String, solved: bool, seconds: f64, problem: Option<String> },
    /// One turn of one simulated agent finished.
    AgentTurn { agents: u32, agent: u32, turn: u32, turns: u32, latency_s: f64, error: Option<String> },
    /// A capability probe step.
    Probe { step: String, detail: String },
}

/// Options that do not change what is measured.
#[derive(Clone, Debug, Default)]
pub struct RunOptions {
    /// Sample the GPU with nvidia-smi once a second and store the timeline.
    pub gpu_sampling: bool,
    pub run_type: Option<String>,
    pub group: Option<String>,
    pub label: Option<String>,
}

/// Where the server is, without its address: `loopback:1234`, `lan:8080`, `remote:443`.
pub fn endpoint_class(base_url: &str) -> String {
    let rest = base_url.split("://").nth(1).unwrap_or(base_url);
    let hostport = rest.split('/').next().unwrap_or("");
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) => (h, Some(p)),
        _ => (hostport, None),
    };
    let kind = if matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1" | "0.0.0.0") {
        "loopback"
    } else if host.starts_with("192.168.") || host.starts_with("10.") || host.ends_with(".local") || host.ends_with(".lan") {
        "lan"
    } else {
        "remote"
    };
    match port {
        Some(p) => format!("{kind}:{p}"),
        None => kind.to_string(),
    }
}

fn merge(base: &mut serde_json::Value, extra: &serde_json::Value) {
    if let (Some(b), Some(e)) = (base.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            b.insert(k.clone(), v.clone());
        }
    }
}

/// Where to send requests: the parts of a run every request needs.
#[derive(Clone, Debug)]
pub struct Target {
    /// Server root, without `/v1`.
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    /// Merged into every request body.
    pub overrides: serde_json::Value,
    /// A hosted OpenAI-style API (not a local engine): llama.cpp-only fields are left out and
    /// `max_completion_tokens` replaces `max_tokens` (see [`hosted_body`]).
    pub hosted: bool,
}

impl RunConfig {
    pub fn target(&self) -> Target {
        Target {
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            api_key: self.api_key.clone(),
            overrides: self.overrides.clone(),
            hosted: is_hosted(self.engine, &self.base_url),
        }
    }
}

/// A server that only says it speaks the OpenAI API and lives outside this machine and network:
/// a hosted API such as a frontier model's, not a local engine.
pub fn is_hosted(engine: EngineKind, base_url: &str) -> bool {
    engine == EngineKind::OpenAiCompatible && endpoint_class(base_url).starts_with("remote")
}

/// The body a hosted API accepts. OpenAI's reasoning models reject `max_tokens` (they take
/// `max_completion_tokens`), and the API refuses unknown fields such as `chat_template_kwargs`.
/// Thinking off sends nothing there (`reasoning_effort: "none"` is not a value every model takes);
/// an explicit effort the user chose is kept.
pub fn hosted_body(mut body: serde_json::Value) -> serde_json::Value {
    if let Some(o) = body.as_object_mut() {
        o.remove("chat_template_kwargs");
        if o.get("reasoning_effort").and_then(|v| v.as_str()) == Some("none") {
            o.remove("reasoning_effort");
        }
        if let Some(n) = o.remove("max_tokens") {
            o.insert("max_completion_tokens".into(), n);
        }
        for k in ["top_k", "min_p", "ignore_eos", "cache_prompt"] {
            o.remove(k);
        }
    }
    body
}

/// When a hosted API answered 400 naming a parameter of the body it does not take (a reasoning
/// model and `temperature`), the body without it, to send once more. None when nothing to drop.
pub fn without_rejected(body: &serde_json::Value, error: &str) -> Option<serde_json::Value> {
    let o = body.as_object()?;
    let lower = error.to_ascii_lowercase();
    let drop: Vec<&String> = o.keys().filter(|k| !matches!(k.as_str(), "model" | "messages" | "stream")).filter(|k| lower.contains(&format!("'{k}'")) || lower.contains(&format!("\"{k}\"")) || lower.contains(&format!("`{k}`"))).collect();
    if drop.is_empty() {
        return None;
    }
    let mut b = body.clone();
    for k in drop {
        b.as_object_mut()?.remove(k);
    }
    Some(b)
}

pub(crate) fn http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(900))
        .connect_timeout(Duration::from_secs(5))
        .no_proxy()
        // A fresh connection for every request. llama-server closes a kept-alive connection
        // after a few requests or seconds; reusing one it just closed failed with "error sending
        // request" before the request reached it (4 of 10 requests of a quick suite against
        // llama.cpp b12359 on a Mac, and the /props read). A local connect costs microseconds.
        .pool_max_idle_per_host(0)
        .build()?)
}

async fn one_request(client: &reqwest::Client, cfg: &RunConfig, prompt: &str, max_tokens: u32, extra: &serde_json::Value) -> Result<RequestTrace> {
    let messages = serde_json::json!([{"role": "user", "content": prompt}]);
    stream_chat_with(client, &cfg.target(), &messages, max_tokens, extra).await
}

/// The body of a streamed chat request: model, messages, `max_tokens`, temperature 0 and usage
/// in the stream, then the target's overrides (thinking, temperature), then `extra` (the
/// scenario's length fields, such as `ignore_eos`).
pub fn request_body(t: &Target, messages: &serde_json::Value, max_tokens: u32, extra: &serde_json::Value) -> serde_json::Value {
    let mut body = serde_json::json!({
        "model": t.model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    merge(&mut body, &t.overrides);
    merge(&mut body, extra);
    crate::engines::magnitude::fit_body(&t.base_url, &mut body);
    if t.hosted { hosted_body(body) } else { body }
}

/// Send one streamed chat request and time it. Detects thinking text on the way.
pub async fn stream_chat(client: &reqwest::Client, t: &Target, messages: &serde_json::Value, max_tokens: u32) -> Result<RequestTrace> {
    stream_chat_with(client, t, messages, max_tokens, &serde_json::json!({})).await
}

/// [`stream_chat`] with extra body fields merged last (see [`request_body`]).
/// A send that failed before any response: connect errors and request errors that are not
/// timeouts (a reused connection the server closed shows up as one).
fn unsent(e: &reqwest::Error) -> bool {
    e.is_connect() || (e.is_request() && !e.is_timeout())
}

pub use crate::error::error_chain;

pub async fn stream_chat_with(client: &reqwest::Client, t: &Target, messages: &serde_json::Value, max_tokens: u32, extra: &serde_json::Value) -> Result<RequestTrace> {
    let body = request_body(t, messages, max_tokens, extra);
    let url = format!("{}/v1/chat/completions", t.base_url.trim_end_matches('/'));
    let mut req = client.post(&url).json(&body);
    if let Some(k) = &t.api_key {
        req = req.bearer_auth(k);
    }
    let prompt_chars: usize = messages
        .as_array()
        .map(|a| a.iter().filter_map(|m| m.get("content").and_then(|c| c.as_str())).map(str::len).sum())
        .unwrap_or(0);
    let retry = req.try_clone();
    let mut started = Instant::now();
    let resp = match req.send().await {
        Ok(r) => r,
        // The request never reached the server (refused, or a connection it had just closed):
        // nothing was generated, so sending it once more cannot double-count anything.
        Err(e) if unsent(&e) => {
            let Some(again) = retry else { return Err(Error::Http(error_chain(&e))) };
            tokio::time::sleep(Duration::from_millis(250)).await;
            started = Instant::now();
            again.send().await.map_err(|e| Error::Http(error_chain(&e)))?
        }
        Err(e) => return Err(Error::Http(error_chain(&e))),
    };
    let mut resp = resp;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        // A hosted API that refuses one parameter (a reasoning model and `temperature`) gets the
        // request once more without it; nothing was generated, so nothing is counted twice.
        match without_rejected(&body, &text).filter(|_| t.hosted && status == reqwest::StatusCode::BAD_REQUEST) {
            Some(b) => {
                let mut again = client.post(&url).json(&b);
                if let Some(k) = &t.api_key {
                    again = again.bearer_auth(k);
                }
                started = Instant::now();
                resp = again.send().await.map_err(|e| Error::Http(error_chain(&e)))?;
                if !resp.status().is_success() {
                    let status = resp.status();
                    let text = resp.text().await.unwrap_or_default();
                    return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
                }
            }
            None => return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>()))),
        }
    }
    let mut trace = RequestTrace { prompt_tokens_estimate: (prompt_chars / 4) as u64, ..Default::default() };
    let mut scanner = super::thinking::ThinkScanner::default();
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    'outer: while let Some(chunk) = stream.next().await {
        buf.extend_from_slice(&chunk?);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line[..line.len() - 1]).to_string();
            match sse::parse_sse_line(&line) {
                SseEvent::Chunk(c) => {
                    let now = started.elapsed().as_secs_f64();
                    let chars = c.content_chars + c.reasoning_chars;
                    if chars > 0 && trace.first_token_s.is_none() {
                        trace.first_token_s = Some(now);
                    }
                    if chars > 0 {
                        trace.text_chunks += 1;
                    }
                    trace.streamed_chars += chars;
                    trace.reasoning_chars += c.reasoning_chars;
                    if !c.content.is_empty() {
                        scanner.feed(&c.content);
                    }
                    trace.end_s = now;
                    if let Some(u) = c.usage {
                        trace.prompt_tokens = Some(u.prompt_tokens);
                        trace.completion_tokens = Some(u.completion_tokens);
                        trace.reasoning_tokens = u.reasoning_tokens;
                        if u.cached_tokens.is_some() {
                            trace.cached_tokens = u.cached_tokens;
                        }
                    }
                    if c.timings.is_some() {
                        trace.timings = c.timings;
                    }
                }
                SseEvent::Done => break 'outer,
                SseEvent::Error(m) => return Err(Error::Http(m)),
                SseEvent::Ignore => {}
            }
        }
    }
    scanner.finish();
    trace.think_tag_chars = scanner.think_chars;
    trace.answer_chars = scanner.answer_chars;
    if trace.end_s == 0.0 {
        trace.end_s = started.elapsed().as_secs_f64();
    }
    Ok(trace)
}

/// A complete (non-streamed) reply.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reply {
    /// The answer with any `<think>` block removed.
    pub answer: String,
    /// Reasoning-field characters (not counting think blocks).
    pub reasoning_chars: usize,
    pub think_tag_chars: usize,
    pub usage: Option<sse::Usage>,
    pub latency_s: f64,
    pub finish_reason: Option<String>,
}

impl Reply {
    pub fn thinking_signals(&self) -> Vec<String> {
        super::thinking::detect(&super::thinking::ThinkingSignals {
            reasoning_chars: self.reasoning_chars,
            think_tag_chars: self.think_tag_chars,
            answer_chars: self.answer.chars().count(),
            reasoning_tokens: self.usage.as_ref().and_then(|u| u.reasoning_tokens),
            completion_tokens: self.usage.as_ref().map(|u| u.completion_tokens),
        })
    }
}

/// Parse a non-streamed `/v1/chat/completions` body.
pub fn parse_reply(body: &serde_json::Value, latency_s: f64) -> Reply {
    let msg = &body["choices"][0]["message"];
    let raw = msg["content"].as_str().unwrap_or("");
    let reasoning = msg["reasoning_content"].as_str().or(msg["reasoning"].as_str()).unwrap_or("");
    let (answer, think) = super::thinking::strip_think(raw);
    let usage = body.get("usage").and_then(|u| {
        Some(sse::Usage {
            prompt_tokens: u.get("prompt_tokens")?.as_u64()?,
            completion_tokens: u.get("completion_tokens")?.as_u64()?,
            reasoning_tokens: u.pointer("/completion_tokens_details/reasoning_tokens").and_then(|x| x.as_u64()),
            cached_tokens: u.pointer("/prompt_tokens_details/cached_tokens").and_then(|x| x.as_u64()),
        })
    });
    Reply {
        answer,
        reasoning_chars: reasoning.chars().count(),
        think_tag_chars: think,
        usage,
        latency_s,
        finish_reason: body["choices"][0]["finish_reason"].as_str().map(String::from),
    }
}

/// Send one non-streamed request. `extra` is merged after the target's overrides
/// (for `response_format`). HTTP errors come back as `Error::Http` with the status first.
pub async fn chat_once(
    client: &reqwest::Client,
    t: &Target,
    messages: &serde_json::Value,
    max_tokens: u32,
    extra: &serde_json::Value,
) -> Result<Reply> {
    let mut body = serde_json::json!({
        "model": t.model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": false,
    });
    merge(&mut body, &t.overrides);
    merge(&mut body, extra);
    crate::engines::magnitude::fit_body(&t.base_url, &mut body);
    if t.hosted {
        body = hosted_body(body);
    }
    let url = format!("{}/v1/chat/completions", t.base_url.trim_end_matches('/'));
    let send = |body: &serde_json::Value| {
        let mut req = client.post(&url).json(body);
        if let Some(k) = &t.api_key {
            req = req.bearer_auth(k);
        }
        req
    };
    let mut started = Instant::now();
    let mut resp = send(&body).send().await?;
    let mut status = resp.status();
    let mut text = resp.text().await?;
    if t.hosted && status == reqwest::StatusCode::BAD_REQUEST {
        if let Some(b) = without_rejected(&body, &text) {
            started = Instant::now();
            resp = send(&b).send().await?;
            status = resp.status();
            text = resp.text().await?;
        }
    }
    let latency = started.elapsed().as_secs_f64();
    if !status.is_success() {
        return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
    }
    let v: serde_json::Value = serde_json::from_str(&text)?;
    if let Some(e) = v.get("error") {
        return Err(Error::Http(e.get("message").and_then(|m| m.as_str()).map(String::from).unwrap_or_else(|| e.to_string())));
    }
    Ok(parse_reply(&v, latency))
}

/// How prompts are sized for this run: characters per token from the server's tokenizer, or the
/// 4-characters estimate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sizing {
    pub chars_per_token: f64,
    /// The server counted the tokens (`/tokenize`).
    pub measured: bool,
}

impl Sizing {
    pub const ESTIMATE: Sizing = Sizing { chars_per_token: suite::CHARS_PER_TOKEN, measured: false };

    fn label(&self) -> &'static str {
        if self.measured { "tokenize" } else { "estimate" }
    }
}

/// Engines with llama.cpp's `POST /tokenize` (`{"content": ...}` answers `{"tokens": [...]}`).
pub fn has_tokenize(engine: EngineKind) -> bool {
    matches!(engine, EngineKind::LlamaCpp | EngineKind::Llamafile)
}

/// Characters per token from a `/tokenize` answer for `text`, when it is believable (1 to 12).
pub fn ratio_from_tokenize(text: &str, answer: &serde_json::Value) -> Option<f64> {
    let n = answer.get("tokens")?.as_array()?.len();
    let r = text.len() as f64 / n.max(1) as f64;
    (n > 0 && (1.0..=12.0).contains(&r)).then_some(r)
}

/// Measure how many characters of Anvil's prompt text make a token on this server, so prompts can
/// be sized to their nominal token counts. Falls back to the estimate when the server cannot say.
pub async fn measure_sizing(client: &reqwest::Client, cfg: &RunConfig) -> Sizing {
    if !has_tokenize(cfg.engine) {
        return Sizing::ESTIMATE;
    }
    let text = suite::prompt(2048, 1);
    let url = format!("{}/tokenize", cfg.base_url.trim_end_matches('/').trim_end_matches("/v1"));
    let mut req = client.post(&url).timeout(Duration::from_secs(10)).json(&serde_json::json!({"content": text, "add_special": false}));
    if let Some(k) = &cfg.api_key {
        req = req.bearer_auth(k);
    }
    let answer = match req.send().await {
        Ok(r) if r.status().is_success() => r.json::<serde_json::Value>().await.ok(),
        _ => None,
    };
    match answer.as_ref().and_then(|a| ratio_from_tokenize(&text, a)) {
        Some(r) => Sizing { chars_per_token: r, measured: true },
        None => Sizing::ESTIMATE,
    }
}

pub(crate) async fn run_scenario(
    client: &reqwest::Client,
    cfg: &RunConfig,
    sc: &Scenario,
    first_request_index: u32,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> ScenarioResult {
    run_scenario_sized(client, cfg, sc, first_request_index, Sizing::ESTIMATE, cancel, on_progress).await
}

pub(crate) async fn run_scenario_sized(
    client: &reqwest::Client,
    cfg: &RunConfig,
    sc: &Scenario,
    first_request_index: u32,
    sizing: Sizing,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> ScenarioResult {
    let total = sc.concurrency * sc.repeats;
    let mut requests = Vec::new();
    let mut errors = Vec::new();
    let mut output_tokens = 0u64;
    let mut wall = 0.0f64;
    let mut round_tps = Vec::new();
    let mut done = 0u32;
    let extra = suite::length_fields(sc, cfg.engine);
    // A fresh tag at the very start of every prompt: the fixed request numbers sent the same text on every
    // run, so a repeat run read prefill from the engine's prompt cache (45k tok/s instead of 7k).
    let run_tag = uuid::Uuid::new_v4().simple().to_string()[..10].to_string();
    // The first request of a long prompt is the first batch that large (kernel setup, graph
    // capture, KV allocation): with 3 rounds it alone could mark the scenario noisy. One
    // unmeasured request of the same shape, under its own tag, goes first.
    let warmed = cfg.warmup && sc.prompt_tokens >= WARM_EACH_FROM && !cancel.load(Ordering::Relaxed);
    if warmed {
        let text = suite::prompt_sized(sc.prompt_tokens, first_request_index + 999, sizing.chars_per_token);
        let warm_tag = uuid::Uuid::new_v4().simple().to_string()[..10].to_string();
        let _ = one_request(client, cfg, &format!("[{warm_tag}] {text}"), 8, &serde_json::json!({})).await;
    }
    for round in 0..sc.repeats {
        if cancel.load(Ordering::Relaxed) {
            errors.push("cancelled".into());
            break;
        }
        let round_start = Instant::now();
        let futures = (0..sc.concurrency).map(|i| {
            let request_index = first_request_index + round * sc.concurrency + i;
            let text = if sc.fixed_output { suite::long_prompt(sc.prompt_tokens, request_index, sc.max_tokens) } else { suite::prompt_sized(sc.prompt_tokens, request_index, sizing.chars_per_token) };
            let p = format!("[{run_tag}] {text}");
            let extra = &extra;
            async move { one_request(client, cfg, &p, sc.max_tokens, extra).await }
        });
        let results = futures_util::future::join_all(futures).await;
        let round_wall = round_start.elapsed().as_secs_f64();
        wall += round_wall;
        let mut round_tokens = 0u64;
        let mut round_ok = false;
        for r in results {
            done += 1;
            match r {
                Ok(trace) => {
                    let mut m = metrics::request_metrics(&trace);
                    m.ended_early = suite::ended_early(sc, m.output_tokens);
                    output_tokens += m.output_tokens;
                    round_tokens += m.output_tokens;
                    round_ok = true;
                    on_progress(Progress::Request { scenario: sc.id.clone(), done, total, metrics: Some(m.clone()), error: None });
                    requests.push(m);
                }
                Err(e) => {
                    on_progress(Progress::Request { scenario: sc.id.clone(), done, total, metrics: None, error: Some(e.to_string()) });
                    errors.push(e.to_string());
                }
            }
        }
        if round_ok && round_wall > 0.0 {
            round_tps.push(round_tokens as f64 / round_wall);
        }
    }
    let col = |f: fn(&RequestMetrics) -> f64| requests.iter().map(f).collect::<Vec<_>>();
    ScenarioResult {
        id: sc.id.clone(),
        description: suite::describe(sc, cfg.engine),
        concurrency: sc.concurrency,
        prompt_tokens_target: sc.prompt_tokens,
        max_tokens: sc.max_tokens,
        ttft_s: metrics::summarize(&col(|m| m.ttft_s)),
        prefill_tps: metrics::summarize(&col(|m| m.prefill_tps)),
        decode_tps: metrics::summarize(&col(|m| m.decode_tps)),
        aggregate_tps: if wall > 0.0 { output_tokens as f64 / wall } else { 0.0 },
        output_tokens: metrics::summarize(&col(|m| m.output_tokens as f64)),
        prompt_tokens: metrics::summarize(&col(|m| m.prompt_tokens as f64)),
        round_tps: metrics::summarize(&round_tps),
        ended_early: requests.iter().filter(|m| m.ended_early).count() as u32,
        ignore_eos: extra.get("ignore_eos").is_some(),
        prompt_sizing: if sc.fixed_output { Sizing::ESTIMATE.label().into() } else { sizing.label().into() },
        warmed,
        requests,
        errors,
    }
}

/// Scenarios with prompts at least this long get their own unmeasured request first.
pub const WARM_EACH_FROM: u32 = 8192;

/// One unmeasured short request: loads a model that loads on first use (Ollama, LM Studio JIT,
/// the llama.cpp router) and sets up first-use kernels, so the first measured request does not
/// carry them. Its prompt shares no prefix with any test prompt, so it seeds no cache.
pub async fn warm_up(client: &reqwest::Client, cfg: &RunConfig) -> Result<()> {
    one_request(client, cfg, &suite::prompt(32, 0), 16, &serde_json::json!({})).await.map(|_| ())
}

/// The number a scenario is read for and its spread across runs: total throughput per round
/// when requests run at once, prefill speed for long prompts, decode speed otherwise.
pub fn primary(s: &ScenarioResult) -> (&'static str, &metrics::Stats) {
    if s.concurrency > 1 {
        ("total throughput", &s.round_tps)
    } else if s.prompt_tokens_target >= 1024 {
        ("prefill speed", &s.prefill_tps)
    } else {
        ("decode speed", &s.decode_tps)
    }
}

/// Fewest runs the noise check needs.
pub const NOISE_MIN_RUNS: usize = 3;
/// Spread (coefficient of variation) above which a scenario counts as noisy.
pub const NOISE_CV: f64 = 0.10;

/// Decide whether the numbers can be trusted, with reasons.
pub fn assess(scenarios: &[ScenarioResult], thinking: &str) -> (Validity, Vec<String>) {
    let mut notes = Vec::new();
    let mut validity = Validity::Valid;
    for s in scenarios {
        if s.requests.is_empty() {
            notes.push(format!("{}: no request succeeded", s.id));
            validity = Validity::Invalid;
            continue;
        }
        if !s.errors.is_empty() {
            notes.push(format!("{}: {} of {} requests failed", s.id, s.errors.len(), s.errors.len() + s.requests.len()));
            if validity == Validity::Valid {
                validity = Validity::Noisy;
            }
        }
        if s.requests.iter().all(|r| r.output_tokens == 0) {
            notes.push(format!("{}: the model produced no tokens", s.id));
            validity = Validity::Invalid;
        }
        // Every scenario gets the noise check on the number it is read for.
        let (what, st) = primary(s);
        if st.n >= NOISE_MIN_RUNS {
            if st.cv > NOISE_CV {
                notes.push(format!("{}: {what} varied by {:.0}% between runs", s.id, st.cv * 100.0));
                if validity == Validity::Valid {
                    validity = Validity::Noisy;
                }
            }
        } else if st.n > 0 || s.concurrency == 1 {
            notes.push(format!("{}: only {} run{} of {what}, too few to check the noise (needs {NOISE_MIN_RUNS})", s.id, st.n, if st.n == 1 { "" } else { "s" }));
        }
        if s.ended_early > 0 {
            let lens: Vec<f64> = s.requests.iter().map(|r| r.output_tokens as f64).collect();
            notes.push(format!(
                "{}: {} of {} requests ended early (median {:.0} of {} tokens), so its speed is for shorter runs and it is not compared as a full-length run",
                s.id,
                s.ended_early,
                s.requests.len(),
                metrics::percentile(&lens, 50.0),
                s.max_tokens
            ));
        }
        if s.requests.iter().any(|r| r.token_source == "estimate") {
            notes.push(format!("{}: the server reported no token counts; tokens estimated from characters", s.id));
        }
        let mut flag = |note: String, notes: &mut Vec<String>| {
            notes.push(note);
            if validity == Validity::Valid {
                validity = Validity::Noisy;
            }
        };
        // A long prompt the server counted as much shorter was cut (Ollama truncates to num_ctx
        // without an error) or did not fit: prefill numbers are then for a shorter prompt.
        // Estimated sizing (4 characters a token) can be off by a quarter, so it gets more room.
        let counted = s.requests.iter().all(|r| r.token_source == "usage");
        let floor = if s.prompt_sizing == "tokenize" { 0.8 } else { 0.6 };
        if s.prompt_tokens_target >= 1024 && counted && s.prompt_tokens.n > 0 && s.prompt_tokens.median < floor * s.prompt_tokens_target as f64 {
            flag(
                format!(
                    "{}: the server counted {:.0} of {} prompt tokens: the prompt was cut or the context is too small; prefill numbers are for a shorter prompt",
                    s.id, s.prompt_tokens.median, s.prompt_tokens_target
                ),
                &mut notes,
            );
        }
        // A single request whose prompt mostly came from the cache did not measure prefill.
        if s.concurrency == 1 {
            let shares: Vec<f64> = s.requests.iter().filter(|r| r.prompt_tokens > 0).filter_map(|r| r.cached_tokens.map(|c| c as f64 / r.prompt_tokens as f64)).collect();
            if !shares.is_empty() && metrics::percentile(&shares, 50.0) > 0.10 {
                flag(format!("{}: the server took {:.0}% of the prompt from its cache", s.id, 100.0 * metrics::percentile(&shares, 50.0)), &mut notes);
            }
        }
        // Decode speed over answers far shorter than asked for is not comparable across models.
        if s.concurrency == 1 && !s.id.starts_with("long-output") && s.prompt_tokens_target < 1024 && s.output_tokens.n > 0 && s.output_tokens.median < 0.5 * s.max_tokens as f64 {
            notes.push(format!(
                "{}: answers were short (median {:.0} of up to {} tokens), so its decode speed is over short runs",
                s.id, s.output_tokens.median, s.max_tokens
            ));
        }
        let buffered = s.requests.iter().filter(|r| r.buffered).count();
        if buffered > 0 {
            notes.push(format!("{}: {} of {} replies arrived in one piece (the server buffered them), so they give no decode speed", s.id, buffered, s.requests.len()));
        }
    }
    // Reading a much longer prompt can never be faster: when it is, the engine served the prompt
    // from a cache and prefill numbers mean nothing.
    let single: Vec<&ScenarioResult> = scenarios.iter().filter(|s| s.concurrency == 1 && s.ttft_s.n > 0).collect();
    for long in &single {
        if let Some(short) = single.iter().find(|s| long.prompt_tokens_target >= 8 * s.prompt_tokens_target.max(1) && long.ttft_s.median <= s.ttft_s.median) {
            notes.push(format!(
                "{}: time to first token ({:.2} s) did not grow over {} ({:.2} s) with a much longer prompt; the engine likely answered from a prompt cache",
                long.id, long.ttft_s.median, short.id, short.ttft_s.median
            ));
            if validity == Validity::Valid {
                validity = Validity::Noisy;
            }
        }
    }
    let _ = thinking;
    (validity, notes)
}

/// Run the whole suite. Long: report progress through `on_progress`; stop early with `cancel`.
pub async fn run(cfg: RunConfig, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    run_with(cfg, RunOptions::default(), cancel, on_progress).await
}

/// Start the GPU sampler when asked; it reports each reading as progress.
pub fn start_gpu(enabled: bool, on_progress: &Arc<dyn Fn(Progress) + Send + Sync>) -> Option<super::gpu::Sampler> {
    if !enabled {
        return None;
    }
    let p = on_progress.clone();
    Some(super::gpu::Sampler::start(Duration::from_secs(1), Arc::new(move |sample| p(Progress::Gpu { sample }))))
}

/// Finish the sampler: None when it never got a reading.
pub fn finish_gpu(s: Option<super::gpu::Sampler>) -> Option<super::gpu::GpuTimeline> {
    s.map(|s| s.finish()).filter(|t| !t.samples.is_empty())
}

/// [`run`] with options: GPU sampling, run type and grouping.
pub async fn run_with(cfg: RunConfig, opts: RunOptions, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    if cfg.suite.scenarios.is_empty() {
        return Err(Error::Invalid("suite has no scenarios".into()));
    }
    let client = http_client()?;
    let sampler = start_gpu(opts.gpu_sampling, &on_progress);
    if cfg.warmup {
        on_progress(Progress::Warmup);
        if let Err(e) = warm_up(&client, &cfg).await {
            finish_gpu(sampler);
            return Err(Error::Http(format!("warm-up request failed: {e}")));
        }
    }
    let engine_state = engine_snapshot(&client, &cfg).await;
    let sizing = measure_sizing(&client, &cfg).await;
    let total = cfg.suite.scenarios.len();
    let mut scenarios = Vec::new();
    for (i, sc) in cfg.suite.scenarios.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        on_progress(Progress::Scenario { index: i, total, id: sc.id.clone() });
        let request_index = 1000 * (i as u32 + 1);
        scenarios.push(run_scenario_sized(&client, &cfg, sc, request_index, sizing, &cancel, on_progress.as_ref()).await);
    }
    let gpu = finish_gpu(sampler);
    let (validity, mut validity_notes) = assess(&scenarios, &cfg.thinking);
    if cancel.load(Ordering::Relaxed) {
        validity_notes.push("the run was cancelled before it finished".into());
    }
    if let Some(g) = &gpu {
        validity_notes.extend(g.notes.iter().cloned());
    }
    on_progress(Progress::Finished);
    let mut r = result_shell(&cfg, &opts);
    r.engine_state = engine_state;
    r.scenarios = scenarios;
    r.validity = if cancel.load(Ordering::Relaxed) { Validity::Invalid } else { validity };
    r.validity_notes = validity_notes;
    r.gpu = gpu;
    r.observe_thinking();
    Ok(r)
}

/// A unique result id: time, model, run type and a short random suffix.
pub fn new_result_id(model: &str, tag: &str) -> String {
    let now = chrono::Utc::now();
    let rnd = uuid::Uuid::new_v4().simple().to_string();
    let tag = if tag.is_empty() { String::new() } else { format!("-{tag}") };
    format!("{}-{}{}-{}", now.format("%Y%m%d-%H%M%S"), sanitize_id(model), tag, &rnd[..4])
}

/// The engine's own report of the model, quant, context and slots (after warm-up loaded the
/// model), with where every setting came from: the profile's values are recorded as assumed,
/// never as the engine's.
pub async fn engine_snapshot(client: &reqwest::Client, cfg: &RunConfig) -> Option<super::snapshot::EngineSnapshot> {
    let read = super::snapshot::read(client, &cfg.base_url, cfg.engine, &cfg.model, cfg.api_key.as_deref()).await;
    Some(super::snapshot::with_provenance(read, cfg.profile.as_ref()))
}

/// A result with the run's identity filled in and nothing measured yet. The profile is kept
/// with its model cut to the file name (a llama.cpp profile names a full path).
pub fn result_shell(cfg: &RunConfig, opts: &RunOptions) -> BenchResult {
    let now = chrono::Utc::now();
    let run_type = opts.run_type.clone().unwrap_or_else(|| "suite".into());
    BenchResult {
        schema: RESULT_SCHEMA.into(),
        id: new_result_id(&cfg.model, if run_type == "suite" { "" } else { &run_type }),
        created_at: now.to_rfc3339(),
        anvil_version: env!("CARGO_PKG_VERSION").into(),
        engine: cfg.engine,
        engine_version: cfg.engine_version.clone(),
        endpoint: endpoint_class(&cfg.base_url),
        model: public_model_id(&cfg.model),
        suite: cfg.suite.id.clone(),
        thinking: cfg.thinking.clone(),
        thinking_requested: cfg.thinking.clone(),
        profile: cfg.profile.clone().map(|mut p| {
            p.model = public_model_id(&p.model);
            p.draft_model = p.draft_model.as_deref().map(public_model_id);
            p.mmproj = p.mmproj.as_deref().map(public_model_id);
            // These launch-only fields can contain paths, addresses and credentials.
            // Keep the sampler and thinking settings used to reproduce a request.
            p.args.clear();
            p.env.clear();
            p.extra.clear();
            p.allow_loader_env = false;
            p
        }),
        hardware: cfg.hardware.clone(),
        run_type,
        group: opts.group.clone(),
        label: opts.label.clone(),
        source: Some("anvil".into()),
        ..Default::default()
    }
}

/// A model id safe to store: file paths are cut to the file name (they name the user's folders).
pub fn public_model_id(id: &str) -> String {
    let looks_like_path = id.contains('\\') || id.starts_with('/') || id.contains(":/") || id.contains(":\\") || id.to_ascii_lowercase().ends_with(".gguf");
    if looks_like_path {
        // A split GGUF is named by its first shard; record the model, not the shard.
        super::snapshot::without_shard(id.rsplit(['/', '\\']).next().unwrap_or(id))
    } else {
        id.to_string()
    }
}

fn sanitize_id(s: &str) -> String {
    public_model_id(s)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '-' })
        .take(60)
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn error_chain_names_the_causes() {
        #[derive(Debug)]
        struct Outer(std::io::Error);
        impl std::fmt::Display for Outer {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                write!(f, "error sending request")
            }
        }
        impl std::error::Error for Outer {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                Some(&self.0)
            }
        }
        let inner = std::io::Error::new(std::io::ErrorKind::ConnectionReset, "connection reset by peer");
        assert_eq!(error_chain(&Outer(inner)), "error sending request: connection reset by peer");
    }

    #[tokio::test]
    async fn a_refused_request_is_sent_once_more_and_then_reported_with_its_cause() {
        // Nothing listens on this port: both tries are refused.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let t = Target { base_url: format!("http://127.0.0.1:{port}"), model: "m".into(), api_key: None, overrides: serde_json::json!({}), hosted: false };
        let started = Instant::now();
        let err = stream_chat_with(&http_client().unwrap(), &t, &serde_json::json!([]), 1, &serde_json::json!({})).await.unwrap_err();
        assert!(started.elapsed() >= Duration::from_millis(250), "it waited and tried again");
        assert!(err.to_string().contains("error sending request") && err.to_string().matches(": ").count() >= 2, "{err}");
    }

    #[test]
    fn a_long_prompt_answered_as_fast_as_a_short_one_is_flagged() {
        let sc = |id: &str, prompt: u32, ttft: f64| ScenarioResult {
            id: id.into(),
            description: String::new(),
            concurrency: 1,
            prompt_tokens_target: prompt,
            max_tokens: 64,
            requests: vec![],
            ttft_s: metrics::Stats { n: 3, median: ttft, mean: ttft, ..Default::default() },
            prefill_tps: Default::default(),
            decode_tps: Default::default(),
            aggregate_tps: 0.0,
            errors: vec![],
            ..Default::default()
        };
        let (_, notes) = assess(&[sc("chat", 64, 0.09), sc("prefill-4k", 4096, 0.08)], "off");
        assert!(notes.iter().any(|n| n.contains("prefill-4k") && n.contains("prompt cache")), "{notes:?}");
        let (_, notes) = assess(&[sc("chat", 64, 0.09), sc("prefill-4k", 4096, 0.6)], "off");
        assert!(!notes.iter().any(|n| n.contains("prompt cache")), "{notes:?}");
    }

    #[test]
    fn hosted_apis_get_a_body_they_accept() {
        assert!(is_hosted(EngineKind::OpenAiCompatible, "https://api.openai.com"));
        assert!(!is_hosted(EngineKind::OpenAiCompatible, "http://127.0.0.1:8000"), "a local unnamed server keeps llama.cpp fields");
        assert!(!is_hosted(EngineKind::LlamaCpp, "https://gpu.example.com"));
        let mut c = cfg("https://api.openai.com", "off", tiny_suite());
        c.engine = EngineKind::OpenAiCompatible;
        let b = request_body(&c.target(), &serde_json::json!([]), 256, &serde_json::json!({}));
        assert!(b.get("chat_template_kwargs").is_none() && b.get("reasoning_effort").is_none() && b.get("max_tokens").is_none(), "{b}");
        assert_eq!(b["max_completion_tokens"], 256);
        let mut on = c.clone();
        on.overrides = serde_json::json!({"reasoning_effort": "high"});
        assert_eq!(request_body(&on.target(), &serde_json::json!([]), 9, &serde_json::json!({}))["reasoning_effort"], "high", "a chosen effort is kept");
        // A 400 naming a parameter drops it for one more try; anything else is not retried.
        let err = r#"{"error":{"message":"Unsupported value: 'temperature' does not support 0.0 with this model.","param":"temperature"}}"#;
        let again = without_rejected(&b, err).unwrap();
        assert!(again.get("temperature").is_none() && again.get("messages").is_some());
        assert!(without_rejected(&b, "rate limited").is_none());
    }

    #[tokio::test]
    async fn a_hosted_400_on_one_parameter_is_retried_without_it() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        let n = calls.clone();
        let url = testserver::serve(move |b| {
            n.fetch_add(1, Ordering::SeqCst);
            if b.get("temperature").is_some() {
                (400, "application/json", r#"{"error":{"message":"Unsupported parameter: 'temperature'"}}"#.into())
            } else {
                (200, "application/json", testserver::reply("42", None, 3))
            }
        });
        let t = Target { base_url: url, model: "m".into(), api_key: None, overrides: serde_json::json!({}), hosted: true };
        let r = chat_once(&http_client().unwrap(), &t, &serde_json::json!([]), 10, &serde_json::json!({})).await.unwrap();
        assert_eq!(r.answer, "42");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn endpoint_classes() {
        assert_eq!(endpoint_class("http://127.0.0.1:1234"), "loopback:1234");
        assert_eq!(endpoint_class("http://localhost:8080/v1"), "loopback:8080");
        assert_eq!(endpoint_class("http://192.168.1.20:11434"), "lan:11434");
        assert_eq!(endpoint_class("https://api.example.com"), "remote");
    }

    use crate::bench::testserver;

    pub(crate) fn cfg(base_url: &str, thinking: &str, suite: Suite) -> RunConfig {
        RunConfig {
            base_url: base_url.into(),
            model: "C:\\models\\m.gguf".into(),
            api_key: None,
            suite,
            overrides: crate::bench::thinking::overrides(thinking),
            thinking: thinking.into(),
            engine: EngineKind::LmStudio,
            engine_version: None,
            profile: None,
            hardware: None,
            warmup: true,
        }
    }

    fn tiny_suite() -> Suite {
        Suite { id: "t".into(), name: "t".into(), description: "".into(), scenarios: vec![suite::Scenario { id: "chat".into(), description: "".into(), prompt_tokens: 32, max_tokens: 16, concurrency: 2, repeats: 2, fixed_output: false }] }
    }

    fn quiet() -> Arc<dyn Fn(Progress) + Send + Sync> {
        Arc::new(|_| {})
    }

    #[tokio::test]
    async fn honest_engine_observes_off() {
        let url = testserver::serve(|_| (200, "text/event-stream", testserver::sse("", &["Hello", " there"], 3, 20)));
        let r = run(cfg(&url, "off", tiny_suite()), Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
        assert_eq!(r.thinking_requested, "off");
        assert_eq!(r.thinking_observed.as_ref().unwrap().state, "off");
        assert_eq!(r.thinking_observed.as_ref().unwrap().requests, 4);
        assert!(!r.thinking_forced);
        assert_eq!(r.model, "m.gguf");
        assert_eq!(r.source.as_deref(), Some("anvil"));
        assert!(r.id.contains("m.gguf"));
    }

    #[tokio::test]
    async fn engine_that_forces_thinking_is_flagged() {
        // Ignores enable_thinking=false and thinks anyway, like Bionic did.
        let url = testserver::serve(|_| (200, "text/event-stream", testserver::sse("Let me think about this carefully.", &["Hi"], 40, 20)));
        let r = run(cfg(&url, "off", tiny_suite()), Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
        let o = r.thinking_observed.as_ref().unwrap();
        assert_eq!(o.state, "on");
        assert_eq!(o.signals["reasoning_field"], 4);
        assert!(r.thinking_forced);
        assert_eq!(r.validity, Validity::Noisy);
        assert!(r.validity_notes.iter().any(|n| n.contains("thinking forced by engine")));
    }

    #[tokio::test]
    async fn think_tags_in_content_count_as_thinking() {
        let url = testserver::serve(|_| (200, "text/event-stream", testserver::sse("", &["<thi", "nk>hmm, ok</think>", "Answer"], 9, 20)));
        let r = run(cfg(&url, "off", tiny_suite()), Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
        assert!(r.thinking_forced);
        assert_eq!(r.thinking_observed.as_ref().unwrap().signals["think_tags"], 4);
    }

    #[tokio::test]
    async fn hidden_tokens_count_as_thinking() {
        // 2 visible characters but 500 completion tokens: the server generated text it hid.
        let url = testserver::serve(|_| (200, "text/event-stream", testserver::sse("", &["Hi"], 500, 20)));
        let r = run(cfg(&url, "off", tiny_suite()), Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
        assert_eq!(r.thinking_observed.as_ref().unwrap().signals["hidden_tokens"], 4);
        assert!(r.thinking_forced);
    }

    #[tokio::test]
    async fn reasoning_token_usage_counts_as_thinking() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":30,\"completion_tokens_details\":{\"reasoning_tokens\":28}}}\n\ndata: [DONE]\n\n";
        let url = testserver::serve(move |_| (200, "text/event-stream", body.to_string()));
        let r = run(cfg(&url, "off", tiny_suite()), Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
        let o = r.thinking_observed.as_ref().unwrap();
        assert_eq!(o.signals["reasoning_tokens"], 4);
        assert_eq!(o.reasoning_tokens, 4 * 28);
    }

    #[tokio::test]
    async fn non_streamed_reply_detects_thinking() {
        let url = testserver::serve(|_| (200, "application/json", testserver::reply("<think>a b c</think>42", None, 20)));
        let client = http_client().unwrap();
        let t = cfg(&url, "off", tiny_suite()).target();
        let r = chat_once(&client, &t, &serde_json::json!([{"role":"user","content":"x"}]), 10, &serde_json::json!({})).await.unwrap();
        assert_eq!(r.answer, "42");
        assert_eq!(r.thinking_signals(), vec!["think_tags".to_string()]);
        let err = testserver::serve(|_| (502, "application/json", "{\"error\":\"structured_output_failed\"}".into()));
        let t = cfg(&err, "off", tiny_suite()).target();
        let e = chat_once(&client, &t, &serde_json::json!([]), 10, &serde_json::json!({})).await.unwrap_err();
        assert!(e.to_string().contains("502"));
    }

    #[test]
    fn request_body_sends_ignore_eos_only_where_it_is_honoured() {
        let t = cfg("http://127.0.0.1:1", "off", tiny_suite()).target();
        let long = suite::Scenario { id: "long-output".into(), description: String::new(), prompt_tokens: 64, max_tokens: 1024, concurrency: 1, repeats: 5, fixed_output: true };
        let msgs = serde_json::json!([{"role": "user", "content": "x"}]);
        for e in [EngineKind::LlamaCpp, EngineKind::Llamafile, EngineKind::LlamaSwap, EngineKind::Vllm, EngineKind::Sglang] {
            let b = request_body(&t, &msgs, 1024, &suite::length_fields(&long, e));
            assert_eq!(b["ignore_eos"], true, "{e:?}");
            assert_eq!(b["max_tokens"], 1024);
            assert_eq!(b["chat_template_kwargs"]["enable_thinking"], false, "the thinking switch is kept");
        }
        for e in [EngineKind::LmStudio, EngineKind::Ollama] {
            assert!(request_body(&t, &msgs, 1024, &suite::length_fields(&long, e)).get("ignore_eos").is_none(), "{e:?}");
        }
        let chat = suite::Scenario { fixed_output: false, ..long };
        assert!(request_body(&t, &msgs, 256, &suite::length_fields(&chat, EngineKind::LlamaCpp)).get("ignore_eos").is_none(), "only fixed-length scenarios");
    }

    fn long_suite() -> Suite {
        let sc = suite::Scenario { id: "long-output".into(), description: String::new(), prompt_tokens: 64, max_tokens: 100, concurrency: 1, repeats: 3, fixed_output: true };
        Suite { id: "t".into(), name: "t".into(), description: "".into(), scenarios: vec![sc] }
    }

    #[tokio::test]
    async fn long_output_asks_for_its_full_length_and_flags_short_answers() {
        use std::sync::atomic::AtomicUsize;
        for (engine, honoured) in [(EngineKind::LlamaCpp, true), (EngineKind::LmStudio, false)] {
            let flagged = Arc::new(AtomicUsize::new(0));
            let seen = flagged.clone();
            // 30 tokens where 100 were asked for: every answer ended early.
            let url = testserver::serve(move |b| {
                if b.get("ignore_eos") == Some(&serde_json::Value::Bool(true)) {
                    seen.fetch_add(1, Ordering::SeqCst);
                }
                (200, "text/event-stream", testserver::sse("", &["word ".repeat(30).as_str()], 30, 20))
            });
            let mut c = cfg(&url, "off", long_suite());
            c.engine = engine;
            let r = run(c, Arc::new(AtomicBool::new(false)), quiet()).await.unwrap();
            let s = &r.scenarios[0];
            assert_eq!(flagged.load(Ordering::SeqCst), if honoured { 3 } else { 0 }, "{engine:?}");
            assert_eq!(s.ignore_eos, honoured);
            assert_eq!((s.ended_early, s.output_tokens.median, s.output_tokens.n), (3, 30.0, 3));
            assert!(s.requests.iter().all(|m| m.ended_early));
            assert!(s.description.contains(if honoured { "exactly 100 tokens" } else { "up to 100 tokens" }), "{}", s.description);
            assert!(r.validity_notes.iter().any(|n| n.starts_with("long-output: 3 of 3 requests ended early (median 30 of 100 tokens)")), "{:?}", r.validity_notes);
        }
    }

    #[test]
    fn every_scenario_gets_the_noise_check_on_its_own_number() {
        let st = |n: usize, cv: f64| metrics::Stats { n, mean: 100.0, median: 100.0, cv, ..Default::default() };
        let base = |id: &str, c: u32, prompt: u32| ScenarioResult {
            id: id.into(),
            concurrency: c,
            prompt_tokens_target: prompt,
            max_tokens: 64,
            requests: vec![RequestMetrics { output_tokens: 64, ..Default::default() }],
            ttft_s: st(5, 0.0),
            decode_tps: st(5, 0.02),
            prefill_tps: st(5, 0.02),
            round_tps: st(5, 0.02),
            ..Default::default()
        };
        // Parallel requests are read for total throughput per round, which varied by 30%.
        let mut par = base("parallel-4", 4, 64);
        par.round_tps = st(5, 0.30);
        let (v, notes) = assess(&[base("chat", 1, 64), par], "off");
        assert_eq!(v, Validity::Noisy);
        assert!(notes.iter().any(|n| n == "parallel-4: total throughput varied by 30% between runs"), "{notes:?}");
        // A long prompt is read for prefill speed.
        let mut pre = base("prefill-4k", 1, 4096);
        pre.prefill_tps = st(5, 0.25);
        pre.ttft_s = metrics::Stats { n: 5, median: 2.0, ..Default::default() };
        let (v, notes) = assess(&[pre], "off");
        assert_eq!(v, Validity::Noisy);
        assert!(notes.iter().any(|n| n == "prefill-4k: prefill speed varied by 25% between runs"), "{notes:?}");
        // Too few runs to tell is said, not passed in silence.
        let mut few = base("chat", 1, 64);
        few.decode_tps = st(2, 0.5);
        let (v, notes) = assess(&[few], "off");
        assert_eq!(v, Validity::Valid);
        assert!(notes.iter().any(|n| n == "chat: only 2 runs of decode speed, too few to check the noise (needs 3)"), "{notes:?}");
        // Steady numbers with enough runs: no note at all.
        let (v, notes) = assess(&[base("chat", 1, 64)], "off");
        assert_eq!((v, notes.len()), (Validity::Valid, 0), "{notes:?}");
    }

    #[test]
    fn cut_prompts_cached_prompts_and_short_answers_are_said() {
        let st = |median: f64| metrics::Stats { n: 5, median, mean: median, ..Default::default() };
        let req = |prompt: u64, cached: Option<u64>| RequestMetrics { output_tokens: 128, prompt_tokens: prompt, cached_tokens: cached, token_source: "usage".into(), ..Default::default() };
        let pre = |counted: f64, sizing: &str| ScenarioResult {
            id: "prefill-16k".into(),
            concurrency: 1,
            prompt_tokens_target: 16384,
            max_tokens: 128,
            requests: vec![req(counted as u64, None)],
            prompt_tokens: st(counted),
            prompt_sizing: sizing.into(),
            ..Default::default()
        };
        // Ollama cut a 16K prompt to its 4K context.
        let (v, notes) = assess(&[pre(4096.0, "estimate")], "off");
        assert_eq!(v, Validity::Noisy);
        assert!(notes.iter().any(|n| n.contains("counted 4096 of 16384 prompt tokens")), "{notes:?}");
        // Estimated sizing a quarter off is not a cut prompt; measured sizing is held closer.
        assert!(!assess(&[pre(12500.0, "estimate")], "off").1.iter().any(|n| n.contains("was cut")));
        assert!(assess(&[pre(12500.0, "tokenize")], "off").1.iter().any(|n| n.contains("was cut")));
        // Most of the prompt from the cache: prefill was not measured.
        let mut cached = pre(16384.0, "tokenize");
        cached.requests = vec![req(16384, Some(16000))];
        let (v, notes) = assess(&[cached], "off");
        assert_eq!(v, Validity::Noisy);
        assert!(notes.iter().any(|n| n.contains("% of the prompt from its cache")), "{notes:?}");
        // Short chat answers are said, without changing validity.
        let chat = ScenarioResult { id: "chat".into(), concurrency: 1, prompt_tokens_target: 64, max_tokens: 256, requests: vec![req(64, None)], output_tokens: st(90.0), ..Default::default() };
        let (v, notes) = assess(&[chat], "off");
        assert_eq!(v, Validity::Valid);
        assert!(notes.iter().any(|n| n.contains("answers were short (median 90 of up to 256")), "{notes:?}");
    }

    #[test]
    fn tokenize_answers_give_the_prompt_ratio() {
        let text = "a".repeat(400);
        let tokens = |n: usize| serde_json::json!({ "tokens": vec![1; n] });
        assert_eq!(ratio_from_tokenize(&text, &tokens(100)), Some(4.0));
        assert_eq!(ratio_from_tokenize(&text, &tokens(0)), None, "no tokens: not believable");
        assert_eq!(ratio_from_tokenize(&text, &tokens(10)), None, "40 characters a token: not believable");
        assert_eq!(ratio_from_tokenize(&text, &serde_json::json!({"error": "x"})), None);
        assert!(has_tokenize(EngineKind::LlamaCpp) && !has_tokenize(EngineKind::LmStudio));
    }

    #[test]
    fn public_ids() {
        assert_eq!(public_model_id("C:\\Users\\me\\models\\q.gguf"), "q.gguf");
        assert_eq!(public_model_id("/home/me/q.gguf"), "q.gguf");
        assert_eq!(public_model_id("unsloth/Qwen3.6-GGUF"), "unsloth/Qwen3.6-GGUF");
        assert_eq!(public_model_id("qwen3:8b"), "qwen3:8b");
    }
}
