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
}

impl RunConfig {
    pub fn target(&self) -> Target {
        Target { base_url: self.base_url.clone(), model: self.model.clone(), api_key: self.api_key.clone(), overrides: self.overrides.clone() }
    }
}

pub(crate) fn http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(900))
        .connect_timeout(Duration::from_secs(5))
        .no_proxy()
        .build()?)
}

async fn one_request(client: &reqwest::Client, cfg: &RunConfig, prompt: &str, max_tokens: u32) -> Result<RequestTrace> {
    let messages = serde_json::json!([{"role": "user", "content": prompt}]);
    stream_chat(client, &cfg.target(), &messages, max_tokens).await
}

/// Send one streamed chat request and time it. Detects thinking text on the way.
pub async fn stream_chat(client: &reqwest::Client, t: &Target, messages: &serde_json::Value, max_tokens: u32) -> Result<RequestTrace> {
    let mut body = serde_json::json!({
        "model": t.model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    merge(&mut body, &t.overrides);
    let url = format!("{}/v1/chat/completions", t.base_url.trim_end_matches('/'));
    let mut req = client.post(&url).json(&body);
    if let Some(k) = &t.api_key {
        req = req.bearer_auth(k);
    }
    let prompt_chars: usize = messages
        .as_array()
        .map(|a| a.iter().filter_map(|m| m.get("content").and_then(|c| c.as_str())).map(str::len).sum())
        .unwrap_or(0);
    let started = Instant::now();
    let resp = req.send().await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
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
    let url = format!("{}/v1/chat/completions", t.base_url.trim_end_matches('/'));
    let mut req = client.post(&url).json(&body);
    if let Some(k) = &t.api_key {
        req = req.bearer_auth(k);
    }
    let started = Instant::now();
    let resp = req.send().await?;
    let status = resp.status();
    let text = resp.text().await?;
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

pub(crate) async fn run_scenario(
    client: &reqwest::Client,
    cfg: &RunConfig,
    sc: &Scenario,
    salt_base: u32,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> ScenarioResult {
    let total = sc.concurrency * sc.repeats;
    let mut requests = Vec::new();
    let mut errors = Vec::new();
    let mut output_tokens = 0u64;
    let mut wall = 0.0f64;
    let mut done = 0u32;
    // A fresh tag at the very start of every prompt: the fixed salts sent the same text on every
    // run, so a repeat run read prefill from the engine's prompt cache (45k tok/s instead of 7k).
    let run_tag = uuid::Uuid::new_v4().simple().to_string()[..10].to_string();
    for round in 0..sc.repeats {
        if cancel.load(Ordering::Relaxed) {
            errors.push("cancelled".into());
            break;
        }
        let round_start = Instant::now();
        let futures = (0..sc.concurrency).map(|i| {
            let salt = salt_base + round * sc.concurrency + i;
            let p = format!("[{run_tag}] {}", suite::prompt(sc.prompt_tokens, salt));
            async move { one_request(client, cfg, &p, sc.max_tokens).await }
        });
        let results = futures_util::future::join_all(futures).await;
        wall += round_start.elapsed().as_secs_f64();
        for r in results {
            done += 1;
            match r {
                Ok(trace) => {
                    let m = metrics::request_metrics(&trace);
                    output_tokens += m.output_tokens;
                    on_progress(Progress::Request { scenario: sc.id.clone(), done, total, metrics: Some(m.clone()), error: None });
                    requests.push(m);
                }
                Err(e) => {
                    on_progress(Progress::Request { scenario: sc.id.clone(), done, total, metrics: None, error: Some(e.to_string()) });
                    errors.push(e.to_string());
                }
            }
        }
    }
    let col = |f: fn(&RequestMetrics) -> f64| requests.iter().map(f).collect::<Vec<_>>();
    ScenarioResult {
        id: sc.id.clone(),
        description: sc.description.clone(),
        concurrency: sc.concurrency,
        prompt_tokens_target: sc.prompt_tokens,
        max_tokens: sc.max_tokens,
        ttft_s: metrics::summarize(&col(|m| m.ttft_s)),
        prefill_tps: metrics::summarize(&col(|m| m.prefill_tps)),
        decode_tps: metrics::summarize(&col(|m| m.decode_tps)),
        aggregate_tps: if wall > 0.0 { output_tokens as f64 / wall } else { 0.0 },
        requests,
        errors,
    }
}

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
        if s.decode_tps.n >= 3 && s.concurrency == 1 && s.decode_tps.cv > 0.10 {
            notes.push(format!("{}: decode speed varied by {:.0}% between runs", s.id, s.decode_tps.cv * 100.0));
            if validity == Validity::Valid {
                validity = Validity::Noisy;
            }
        }
        if s.requests.iter().any(|r| r.token_source == "estimate") {
            notes.push(format!("{}: the server reported no token counts; tokens estimated from characters", s.id));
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
        if let Err(e) = one_request(&client, &cfg, &suite::prompt(32, 0), 16).await {
            finish_gpu(sampler);
            return Err(Error::Http(format!("warm-up request failed: {e}")));
        }
    }
    let engine_state = engine_snapshot(&client, &cfg).await;
    let total = cfg.suite.scenarios.len();
    let mut scenarios = Vec::new();
    for (i, sc) in cfg.suite.scenarios.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        on_progress(Progress::Scenario { index: i, total, id: sc.id.clone() });
        let salt = 1000 * (i as u32 + 1);
        scenarios.push(run_scenario(&client, &cfg, sc, salt, &cancel, on_progress.as_ref()).await);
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

/// A result with the run's identity filled in and nothing measured yet.
/// The engine's own report of quant, context, KV type and slots (after warm-up loaded the model),
/// completed from the profile.
pub async fn engine_snapshot(client: &reqwest::Client, cfg: &RunConfig) -> Option<super::snapshot::EngineSnapshot> {
    let read = super::snapshot::read(client, &cfg.base_url, cfg.engine, &cfg.model, cfg.api_key.as_deref()).await;
    super::snapshot::with_profile(read, cfg.profile.as_ref())
}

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
        profile: cfg.profile.clone(),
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
        id.rsplit(['/', '\\']).next().unwrap_or(id).to_string()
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
        };
        let (_, notes) = assess(&[sc("chat", 64, 0.09), sc("prefill-4k", 4096, 0.08)], "off");
        assert!(notes.iter().any(|n| n.contains("prefill-4k") && n.contains("prompt cache")), "{notes:?}");
        let (_, notes) = assess(&[sc("chat", 64, 0.09), sc("prefill-4k", 4096, 0.6)], "off");
        assert!(!notes.iter().any(|n| n.contains("prompt cache")), "{notes:?}");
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
        Suite { id: "t".into(), name: "t".into(), description: "".into(), scenarios: vec![suite::Scenario { id: "chat".into(), description: "".into(), prompt_tokens: 32, max_tokens: 16, concurrency: 2, repeats: 2 }] }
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
    fn public_ids() {
        assert_eq!(public_model_id("C:\\Users\\me\\models\\q.gguf"), "q.gguf");
        assert_eq!(public_model_id("/home/me/q.gguf"), "q.gguf");
        assert_eq!(public_model_id("unsloth/Qwen3.6-GGUF"), "unsloth/Qwen3.6-GGUF");
        assert_eq!(public_model_id("qwen3:8b"), "qwen3:8b");
    }
}
