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

async fn one_request(client: &reqwest::Client, cfg: &RunConfig, prompt: &str, max_tokens: u32) -> Result<RequestTrace> {
    let mut body = serde_json::json!({
        "model": cfg.model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    merge(&mut body, &cfg.overrides);
    let url = format!("{}/v1/chat/completions", cfg.base_url.trim_end_matches('/'));
    let mut req = client.post(&url).json(&body);
    if let Some(k) = &cfg.api_key {
        req = req.bearer_auth(k);
    }
    let started = Instant::now();
    let resp = req.send().await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
    }
    let mut trace = RequestTrace { prompt_tokens_estimate: (prompt.len() / 4) as u64, ..Default::default() };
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
                    trace.end_s = now;
                    if let Some(u) = c.usage {
                        trace.prompt_tokens = Some(u.prompt_tokens);
                        trace.completion_tokens = Some(u.completion_tokens);
                        trace.reasoning_tokens = u.reasoning_tokens;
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
    if trace.end_s == 0.0 {
        trace.end_s = started.elapsed().as_secs_f64();
    }
    Ok(trace)
}

async fn run_scenario(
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
    for round in 0..sc.repeats {
        if cancel.load(Ordering::Relaxed) {
            errors.push("cancelled".into());
            break;
        }
        let round_start = Instant::now();
        let futures = (0..sc.concurrency).map(|i| {
            let salt = salt_base + round * sc.concurrency + i;
            let p = suite::prompt(sc.prompt_tokens, salt);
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
    let _ = thinking;
    (validity, notes)
}

/// Run the whole suite. Long: report progress through `on_progress`; stop early with `cancel`.
pub async fn run(cfg: RunConfig, cancel: Arc<AtomicBool>, on_progress: Arc<dyn Fn(Progress) + Send + Sync>) -> Result<BenchResult> {
    if cfg.suite.scenarios.is_empty() {
        return Err(Error::Invalid("suite has no scenarios".into()));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(900))
        .connect_timeout(Duration::from_secs(5))
        .no_proxy()
        .build()?;
    if cfg.warmup {
        on_progress(Progress::Warmup);
        one_request(&client, &cfg, &suite::prompt(32, 0), 16)
            .await
            .map_err(|e| Error::Http(format!("warm-up request failed: {e}")))?;
    }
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
    let (validity, mut validity_notes) = assess(&scenarios, &cfg.thinking);
    if cancel.load(Ordering::Relaxed) {
        validity_notes.push("the run was cancelled before it finished".into());
    }
    on_progress(Progress::Finished);
    let now = chrono::Utc::now();
    Ok(BenchResult {
        schema: RESULT_SCHEMA.into(),
        id: format!("{}-{}", now.format("%Y%m%d-%H%M%S"), sanitize_id(&cfg.model)),
        created_at: now.to_rfc3339(),
        anvil_version: env!("CARGO_PKG_VERSION").into(),
        engine: cfg.engine,
        engine_version: cfg.engine_version.clone(),
        endpoint: endpoint_class(&cfg.base_url),
        model: public_model_id(&cfg.model),
        suite: cfg.suite.id.clone(),
        thinking: cfg.thinking.clone(),
        profile: cfg.profile.clone(),
        hardware: cfg.hardware.clone(),
        scenarios,
        validity: if cancel.load(Ordering::Relaxed) { Validity::Invalid } else { validity },
        validity_notes,
    })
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
mod tests {
    use super::*;

    #[test]
    fn endpoint_classes() {
        assert_eq!(endpoint_class("http://127.0.0.1:1234"), "loopback:1234");
        assert_eq!(endpoint_class("http://localhost:8080/v1"), "loopback:8080");
        assert_eq!(endpoint_class("http://192.168.1.20:11434"), "lan:11434");
        assert_eq!(endpoint_class("https://api.example.com"), "remote");
    }

    #[test]
    fn public_ids() {
        assert_eq!(public_model_id("C:\\Users\\me\\models\\q.gguf"), "q.gguf");
        assert_eq!(public_model_id("/home/me/q.gguf"), "q.gguf");
        assert_eq!(public_model_id("unsloth/Qwen3.6-GGUF"), "unsloth/Qwen3.6-GGUF");
        assert_eq!(public_model_id("qwen3:8b"), "qwen3:8b");
    }
}
