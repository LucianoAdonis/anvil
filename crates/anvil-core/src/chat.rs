//! Streaming chat against any OpenAI-compatible engine, for the built-in Chat page.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ChatMessage {
    /// "system", "user" or "assistant".
    pub role: String,
    /// Plain text, or OpenAI-style content parts (text and images as `data:` URLs).
    pub content: MessageContent,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum MessageContent {
    Text(String),
    Parts(Vec<ContentPart>),
}

impl From<&str> for MessageContent {
    fn from(s: &str) -> Self {
        MessageContent::Text(s.to_string())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentPart {
    Text { text: String },
    ImageUrl { image_url: ImageUrl },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ImageUrl {
    pub url: String,
}

/// The request fields for a thinking choice ("off", "on", anything else: leave it to the model
/// and server). Off sends `chat_template_kwargs.enable_thinking: false` and, unless
/// `keep_tool_calls`, `reasoning_effort: "none"`: on LM Studio that field stopped models calling
/// tools at all (0 of 3 calls, against 3 of 3 without it), so tool runs leave it out.
pub fn thinking_overrides(thinking: &str, keep_tool_calls: bool) -> serde_json::Value {
    match thinking {
        "off" if keep_tool_calls => serde_json::json!({"chat_template_kwargs": {"enable_thinking": false}}),
        "off" => serde_json::json!({"reasoning_effort": "none", "chat_template_kwargs": {"enable_thinking": false}}),
        "on" => serde_json::json!({"chat_template_kwargs": {"enable_thinking": true}}),
        _ => serde_json::json!({}),
    }
}

/// Images go to the engine embedded in the request, never as links it would fetch.
pub fn check_local_images(messages: &[ChatMessage]) -> Result<()> {
    for m in messages {
        if let MessageContent::Parts(parts) = &m.content {
            for p in parts {
                if let ContentPart::ImageUrl { image_url } = p {
                    if !image_url.url.starts_with("data:image/") {
                        return Err(Error::Invalid("images must be attached as data: URLs".into()));
                    }
                }
            }
        }
    }
    Ok(())
}

/// What the Chat page needs to know about a model: whether it reads images and its context.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ModelCaps {
    /// `Some(true)` when the engine says it takes images, `Some(false)` when it says it does not,
    /// `None` when nothing says either way.
    pub vision: Option<bool>,
    /// Context the model is loaded with (or its maximum when the engine only reports that).
    pub context_length: Option<u64>,
    /// "engine" (the engine reported it), "name" (guessed from the model id) or "unknown".
    pub source: String,
}

/// LM Studio `GET /api/v0/models/{id}`: `type` is "vlm" for vision models, "llm" for text only.
pub fn parse_lmstudio_caps(body: &str) -> Option<ModelCaps> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let kind = v["type"].as_str()?;
    let vision = match kind {
        "vlm" => Some(true),
        "llm" | "embeddings" | "embedding" => Some(false),
        _ => None,
    };
    let context_length = v["loaded_context_length"].as_u64().or_else(|| v["max_context_length"].as_u64());
    Some(ModelCaps { vision, context_length, source: "engine".into() })
}

/// llama.cpp `GET /props`: `modalities.vision` (newer builds) and `default_generation_settings.n_ctx`.
/// A router's own `/props` (`"role": "router"`) describes no model, and its `n_ctx` of 0 is a
/// placeholder, so it gives `None`; ask `/props?model=<id>` instead (`engines::router::model_url`).
pub fn parse_llamacpp_props(body: &str) -> Option<ModelCaps> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v["role"].as_str() == Some("router") {
        return None;
    }
    let ctx = v["default_generation_settings"]["n_ctx"].as_u64().or_else(|| v["n_ctx"].as_u64()).filter(|n| *n > 0);
    let vision = v["modalities"]["vision"].as_bool();
    if ctx.is_none() && vision.is_none() {
        return None;
    }
    Some(ModelCaps { vision, context_length: ctx, source: "engine".into() })
}

/// Ollama `POST /api/show`: `capabilities` lists "vision"; `model_info` has `<arch>.context_length`.
pub fn parse_ollama_show(body: &str) -> Option<ModelCaps> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let vision = v["capabilities"].as_array().map(|c| c.iter().any(|x| x.as_str() == Some("vision")));
    let ctx = v["model_info"].as_object().and_then(|o| o.iter().find(|(k, _)| k.ends_with(".context_length")).and_then(|(_, n)| n.as_u64()));
    if vision.is_none() && ctx.is_none() {
        return None;
    }
    Some(ModelCaps { vision, context_length: ctx, source: "engine".into() })
}

/// A guess from the model id when the engine does not say: common vision families.
pub fn looks_vision_id(id: &str) -> bool {
    let id = id.to_lowercase();
    let token_hit = id.split(|c: char| !c.is_ascii_alphanumeric()).filter(|t| !t.is_empty()).any(|t| {
        matches!(t, "vl" | "vlm" | "vision" | "pixtral" | "moondream" | "moondream2" | "bakllava" | "omni")
            || t.ends_with("vl")
            || t.starts_with("llava")
            || t.starts_with("internvl")
            || t.starts_with("smolvlm")
    });
    token_hit || ["gemma-3", "gemma3", "minicpm-v", "llama4", "mistral-small-3.1"].iter().any(|k| id.contains(k))
}

/// Ask the engine about a model. `engine` is the Anvil engine kind ("lmstudio", "llamacpp",
/// "ollama", ...). Only talks to `base_url`; falls back to a guess from the id.
pub async fn model_caps(base_url: &str, engine: &str, model: &str) -> ModelCaps {
    let base = base_url.trim_end_matches('/');
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(3)).no_proxy().build() else {
        return guess_caps(model);
    };
    let found = match engine {
        "lmstudio" => get_text(client.get(format!("{base}/api/v0/models/{model}"))).await.and_then(|b| parse_lmstudio_caps(&b)),
        "ollama" => get_text(client.post(format!("{base}/api/show")).json(&serde_json::json!({ "model": model }))).await.and_then(|b| parse_ollama_show(&b)),
        "llamacpp" | "llamafile" | "koboldcpp" => match get_text(client.get(format!("{base}/props"))).await {
            // A llama.cpp router: ask about this model without loading it.
            Some(b) if crate::engines::router::is_router_props(&b) => {
                get_text(client.get(crate::engines::router::model_url(base, "props", model))).await.and_then(|b| parse_llamacpp_props(&b))
            }
            b => b.and_then(|b| parse_llamacpp_props(&b)),
        },
        "llamaswap" => get_text(client.get(format!("{base}/upstream/{model}/props"))).await.and_then(|b| parse_llamacpp_props(&b)),
        _ => None,
    };
    match found {
        Some(mut c) => {
            if c.vision.is_none() && looks_vision_id(model) {
                c.vision = Some(true);
            }
            c
        }
        None => guess_caps(model),
    }
}

fn guess_caps(model: &str) -> ModelCaps {
    if looks_vision_id(model) {
        ModelCaps { vision: Some(true), context_length: None, source: "name".into() }
    } else {
        ModelCaps { vision: None, context_length: None, source: "unknown".into() }
    }
}

async fn get_text(req: reqwest::RequestBuilder) -> Option<String> {
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.text().await.ok()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ChatStats {
    pub ttft_s: Option<f64>,
    pub seconds: f64,
    pub completion_tokens: Option<u64>,
    /// completion tokens (reported, else chars / 4) over the time after the first token.
    pub tokens_per_s: Option<f64>,
    pub finish_reason: Option<String>,
    /// Characters at the start of the streamed answer that turned out to be thinking (a lone
    /// `</think>` came later: the template opened the block in the prompt). The UI moves them
    /// from the answer to the reasoning when the reply ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved_to_reasoning: Option<usize>,
    /// Prompt tokens the engine counted, cached ones included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_tokens: Option<u64>,
    /// Prompt tokens served from the engine's prompt cache (llama.cpp `timings.cache_n`, or
    /// OpenAI-style `usage.prompt_tokens_details.cached_tokens`). Absent: the engine did not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_tokens: Option<u64>,
    /// Seconds the engine spent reading the prompt (llama.cpp `timings.prompt_ms`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_seconds: Option<f64>,
}

/// Fold the prompt counts of one streamed chunk into `stats`: llama.cpp's `timings` and the
/// OpenAI-style `usage`. A later chunk's numbers replace an earlier one's.
pub fn read_prompt_counts(v: &serde_json::Value, stats: &mut ChatStats) {
    let num = |x: &serde_json::Value| x.as_u64().or_else(|| x.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64));
    let usage = &v["usage"];
    let timings = &v["timings"];
    let cache_n = num(&timings["cache_n"]);
    let cached = cache_n.or_else(|| num(&usage["prompt_tokens_details"]["cached_tokens"]));
    if let Some(c) = cached {
        stats.cached_tokens = Some(c);
    }
    if let Some(p) = num(&usage["prompt_tokens"]) {
        stats.prompt_tokens = Some(p);
    } else if let Some(p) = num(&timings["prompt_n"]) {
        // llama.cpp's prompt_n counts only the tokens it had to read.
        stats.prompt_tokens = Some(p + cache_n.unwrap_or(0));
    }
    if let Some(ms) = timings["prompt_ms"].as_f64().filter(|ms| *ms >= 0.0) {
        stats.prompt_seconds = Some(ms / 1000.0);
    }
}

const THINK_OPEN: &str = "<think>";
const THINK_CLOSE: &str = "</think>";

#[derive(Debug, Default, Clone, Copy, PartialEq)]
enum ThinkState {
    #[default]
    Start,
    Inside,
    Done,
}

/// Splits a `<think>` block out of answer text as it streams, for engines that put thinking in
/// `content` (llama-server with `--reasoning-format none`, LM Studio without separate reasoning,
/// templates that open the block in the prompt and only stream `</think>`). Only the first block
/// counts, and an opening tag only before any answer text, so a reply that talks about the tags
/// later is left alone. Tags split across pieces are held back until the next piece.
#[derive(Debug, Default, Clone)]
pub struct ThinkSplitter {
    state: ThinkState,
    pending: String,
    answer_started: bool,
    emitted_answer: usize,
    /// Answer characters already handed out that were thinking (see `ChatStats::moved_to_reasoning`).
    pub moved_to_reasoning: usize,
}

/// Length of the longest suffix of `s` that is a proper prefix of `tag`.
fn partial_suffix(s: &str, tag: &str) -> usize {
    (1..tag.len()).rev().find(|n| s.len() >= *n && s.is_char_boundary(s.len() - n) && tag.starts_with(&s[s.len() - n..])).unwrap_or(0)
}

impl ThinkSplitter {
    /// The (answer, thinking) text in this piece.
    pub fn feed(&mut self, text: &str) -> (String, String) {
        let buf = std::mem::take(&mut self.pending) + text;
        let mut rest: &str = &buf;
        let (mut answer, mut think) = (String::new(), String::new());
        loop {
            match self.state {
                ThinkState::Done => {
                    answer.push_str(rest);
                    break;
                }
                ThinkState::Inside => {
                    if let Some(i) = rest.find(THINK_CLOSE) {
                        think.push_str(&rest[..i]);
                        rest = &rest[i + THINK_CLOSE.len()..];
                        self.state = ThinkState::Done;
                        continue;
                    }
                    let keep = partial_suffix(rest, THINK_CLOSE);
                    think.push_str(&rest[..rest.len() - keep]);
                    self.pending = rest[rest.len() - keep..].to_string();
                    break;
                }
                ThinkState::Start => {
                    let open = rest.find(THINK_OPEN);
                    let close = rest.find(THINK_CLOSE);
                    if let Some(c) = close.filter(|c| open.is_none_or(|o| *c < o)) {
                        // A lone closing tag: everything before it was thinking.
                        think.push_str(&answer);
                        think.push_str(&rest[..c]);
                        answer.clear();
                        self.moved_to_reasoning = self.emitted_answer;
                        rest = &rest[c + THINK_CLOSE.len()..];
                        self.state = ThinkState::Done;
                        continue;
                    }
                    if let Some(o) = open {
                        let before = &rest[..o];
                        if !self.answer_started && answer.trim().is_empty() && before.trim().is_empty() {
                            answer.push_str(before);
                            rest = &rest[o + THINK_OPEN.len()..];
                            self.state = ThinkState::Inside;
                        } else {
                            self.state = ThinkState::Done;
                        }
                        continue;
                    }
                    let keep = partial_suffix(rest, THINK_OPEN).max(partial_suffix(rest, THINK_CLOSE));
                    answer.push_str(&rest[..rest.len() - keep]);
                    self.pending = rest[rest.len() - keep..].to_string();
                    break;
                }
            }
        }
        self.answer_started |= !answer.trim().is_empty();
        self.emitted_answer += answer.chars().count();
        (answer, think)
    }

    /// Text held back as a possible tag, at the end of the stream.
    pub fn finish(&mut self) -> (String, String) {
        let p = std::mem::take(&mut self.pending);
        if self.state == ThinkState::Inside { (String::new(), p) } else { (p, String::new()) }
    }
}

/// A whole reply split into (answer, thinking) by the same rules as `ThinkSplitter`.
pub fn split_think(text: &str) -> (String, String) {
    let mut s = ThinkSplitter::default();
    let (mut a, mut t) = s.feed(text);
    let (a2, t2) = s.finish();
    a.push_str(&a2);
    t.push_str(&t2);
    (a, t)
}

/// Wait until `cancel` is set (checked every 200 ms).
pub async fn cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// The answer text and the reasoning text in one streamed line, if any.
pub fn delta_text(line: &str) -> Option<(String, String)> {
    let data = line.trim_end_matches('\r').strip_prefix("data:")?.trim_start();
    if data == "[DONE]" {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(data).ok()?;
    let d = &v["choices"][0]["delta"];
    let content = d["content"].as_str().unwrap_or("").to_string();
    let reasoning = d["reasoning_content"].as_str().or_else(|| d["reasoning"].as_str()).unwrap_or("").to_string();
    (!content.is_empty() || !reasoning.is_empty()).then_some((content, reasoning))
}

/// Stream a chat completion. `on_delta(content, reasoning)` is called for each piece of text.
pub async fn stream_chat(
    base_url: &str,
    model: &str,
    messages: &[ChatMessage],
    overrides: &serde_json::Value,
    max_tokens: u32,
    cancel: &AtomicBool,
    on_delta: impl FnMut(&str, &str),
) -> Result<ChatStats> {
    stream_chat_keyed(base_url, None, model, messages, overrides, max_tokens, cancel, on_delta).await
}

/// `stream_chat` with the endpoint's API key sent as a bearer token. The key never appears in
/// an error message.
#[allow(clippy::too_many_arguments)]
pub async fn stream_chat_keyed(
    base_url: &str,
    api_key: Option<&str>,
    model: &str,
    messages: &[ChatMessage],
    overrides: &serde_json::Value,
    max_tokens: u32,
    cancel: &AtomicBool,
    mut on_delta: impl FnMut(&str, &str),
) -> Result<ChatStats> {
    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    if let (Some(b), Some(o)) = (body.as_object_mut(), overrides.as_object()) {
        for (k, v) in o {
            b.insert(k.clone(), v.clone());
        }
    }
    crate::engines::magnitude::fit_body(base_url, &mut body);
    // An idle limit, not a total one: a long answer is never cut, a dead server is.
    let client = reqwest::Client::builder().read_timeout(Duration::from_secs(1800)).no_proxy().build()?;
    let started = Instant::now();
    let mut req = client.post(format!("{}/v1/chat/completions", base_url.trim_end_matches('/'))).json(&body);
    if let Some(k) = api_key.filter(|k| !k.is_empty()) {
        req = req.bearer_auth(k);
    }
    // Stop works during the prompt's prefill too: dropping the request closes the connection,
    // which llama-server and LM Studio treat as a cancel.
    let resp = tokio::select! {
        r = req.send() => r?,
        _ = cancelled(cancel) => return Ok(ChatStats { finish_reason: Some("cancelled".into()), seconds: started.elapsed().as_secs_f64(), ..Default::default() }),
    };
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let text: String = text.chars().take(300).collect();
        let text = api_key.map(|k| crate::secrets::redact(&text, k)).unwrap_or(text);
        return Err(Error::Http(format!("HTTP {status}: {text}")));
    }
    let mut stats = ChatStats::default();
    let mut chars = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    let mut splitter = ThinkSplitter::default();
    'outer: loop {
        let next = tokio::select! {
            n = stream.next() => n,
            _ = cancelled(cancel) => None,
        };
        if cancel.load(Ordering::Relaxed) {
            stats.finish_reason = Some("cancelled".into());
            break;
        }
        let Some(chunk) = next else { break };
        buf.extend_from_slice(&chunk?);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw[..raw.len() - 1]).to_string();
            if line.trim_end() == "data: [DONE]" {
                break 'outer;
            }
            if let Some((c, r)) = delta_text(&line) {
                if stats.ttft_s.is_none() {
                    stats.ttft_s = Some(started.elapsed().as_secs_f64());
                }
                chars += c.chars().count() + r.chars().count();
                let (answer, think) = splitter.feed(&c);
                if !answer.is_empty() || !think.is_empty() || !r.is_empty() {
                    on_delta(&answer, &(r + &think));
                }
            }
            if let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(data.trim_start()) {
                    if let Some(n) = v["usage"]["completion_tokens"].as_u64() {
                        stats.completion_tokens = Some(n);
                    }
                    read_prompt_counts(&v, &mut stats);
                    if let Some(f) = v["choices"][0]["finish_reason"].as_str() {
                        stats.finish_reason = Some(f.to_string());
                    }
                    if let Some(m) = v["error"]["message"].as_str() {
                        return Err(Error::Http(m.to_string()));
                    }
                }
            }
        }
    }
    let (answer, think) = splitter.finish();
    if !answer.is_empty() || !think.is_empty() {
        on_delta(&answer, &think);
    }
    stats.moved_to_reasoning = (splitter.moved_to_reasoning > 0).then_some(splitter.moved_to_reasoning);
    stats.seconds = started.elapsed().as_secs_f64();
    if let Some(t) = stats.ttft_s {
        let tokens = stats.completion_tokens.map(|n| n as f64).unwrap_or(chars as f64 / 4.0);
        let span = stats.seconds - t;
        if span > 0.0 && tokens > 1.0 {
            stats.tokens_per_s = Some((tokens - 1.0) / span);
        }
    }
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_counts_from_llamacpp_and_openai_chunks() {
        let mut s = ChatStats::default();
        read_prompt_counts(&serde_json::json!({"choices": [{"delta": {"content": "hi"}}]}), &mut s);
        assert_eq!((s.prompt_tokens, s.cached_tokens, s.prompt_seconds), (None, None, None));
        // llama.cpp: timings only; prompt_n is what it had to read, cache_n what it reused.
        read_prompt_counts(&serde_json::json!({"timings": {"prompt_n": 120, "cache_n": 3880, "prompt_ms": 250.0}}), &mut s);
        assert_eq!((s.prompt_tokens, s.cached_tokens, s.prompt_seconds), (Some(4000), Some(3880), Some(0.25)));
        // OpenAI-style usage wins for the total; cache_n still wins for the cached count.
        let mut s = ChatStats::default();
        read_prompt_counts(&serde_json::json!({"usage": {"prompt_tokens": 900, "completion_tokens": 3, "prompt_tokens_details": {"cached_tokens": 850}}}), &mut s);
        assert_eq!((s.prompt_tokens, s.cached_tokens), (Some(900), Some(850)));
        // Old stats without the new fields still read.
        let old: ChatStats = serde_json::from_str(r#"{"ttft_s":0.1,"seconds":1.0,"completion_tokens":5,"tokens_per_s":4.0,"finish_reason":"stop"}"#).unwrap();
        assert_eq!(old.cached_tokens, None);
    }

    #[test]
    fn thinking_fields() {
        assert_eq!(thinking_overrides("off", false), serde_json::json!({"reasoning_effort": "none", "chat_template_kwargs": {"enable_thinking": false}}));
        assert_eq!(thinking_overrides("off", true), serde_json::json!({"chat_template_kwargs": {"enable_thinking": false}}));
        assert_eq!(thinking_overrides("on", false), serde_json::json!({"chat_template_kwargs": {"enable_thinking": true}}));
        assert_eq!(thinking_overrides("default", false), serde_json::json!({}));
    }

    fn pieces(parts: &[&str]) -> (String, String, usize) {
        let mut s = ThinkSplitter::default();
        let (mut a, mut t) = (String::new(), String::new());
        for p in parts {
            let (x, y) = s.feed(p);
            a += &x;
            t += &y;
        }
        let (x, y) = s.finish();
        (a + &x, t + &y, s.moved_to_reasoning)
    }

    #[test]
    fn think_blocks_in_content_become_reasoning() {
        // Tags split across pieces.
        assert_eq!(pieces(&["<thi", "nk>Let me ", "see.</th", "ink>\n\nIt is 4."]), ("\n\nIt is 4.".into(), "Let me see.".into(), 0));
        // No tags at all, and a lone '<' that turns out not to be a tag.
        assert_eq!(pieces(&["a <", "b"]), ("a <b".into(), String::new(), 0));
        // A lone closing tag: the template opened the block; what streamed before was thinking.
        assert_eq!(pieces(&["hmm, ", "ok</think>Answer"]), ("hmm, Answer".into(), "ok".into(), 5));
        // A tag after the answer started is text, and only the first block counts.
        assert_eq!(pieces(&["Use <think> tags"]), ("Use <think> tags".into(), String::new(), 0));
        assert_eq!(pieces(&["<think>a</think>b <think>c</think>"]), ("b <think>c</think>".into(), "a".into(), 0));
        // Cut off while thinking.
        assert_eq!(pieces(&["<think>still going"]), (String::new(), "still going".into(), 0));
        assert_eq!(split_think("<think>x</think>y"), ("y".into(), "x".into()));
    }

    #[test]
    fn deltas() {
        assert_eq!(delta_text(r#"data: {"choices":[{"delta":{"content":"Hi"}}]}"#), Some(("Hi".into(), "".into())));
        assert_eq!(delta_text(r#"data:{"choices":[{"delta":{"reasoning_content":"hm"}}]}"#), Some(("".into(), "hm".into())));
        assert_eq!(delta_text(r#"data: {"choices":[{"delta":{}}]}"#), None);
        assert_eq!(delta_text("data: [DONE]"), None);
        assert_eq!(delta_text(": ping"), None);
    }

    #[test]
    fn deltas_from_real_streams() {
        // Lines captured 2026-11-30 from KoboldCpp 1.125.1 (spaced JSON, reasoning first) and
        // LocalAI 5.1.1 (a first chunk with `"content": null`).
        let kobold = r#"data: {"id": "chatcmpl-A5526696", "object": "chat.completion.chunk", "created": 1796079120, "model": "koboldcpp/Qwen3.5-4B-Q4_K_M", "choices": [{"index": 0, "finish_reason": null, "delta": {"role": "assistant", "reasoning_content": "\n(Reasoning"}}]}"#;
        assert_eq!(delta_text(kobold), Some(("".into(), "\n(Reasoning".into())));
        let kobold_end = r#"data: {"id": "chatcmpl-A5526696", "object": "chat.completion.chunk", "created": 1796079120, "model": "koboldcpp/Qwen3.5-4B-Q4_K_M", "choices": [{"index": 0, "finish_reason": "length", "delta": {"role": "assistant", "content": ""}}]}"#;
        assert_eq!(delta_text(kobold_end), None);
        let localai_first = r#"data: {"created":1796079751,"object":"chat.completion.chunk","id":"37a1bcef","model":"anvil-e2e-qwen","choices":[{"index":0,"finish_reason":null,"delta":{"role":"assistant","content":null}}],"service_tier":"default"}"#;
        assert_eq!(delta_text(localai_first), None);
        let localai = r#"data: {"created":1796079751,"object":"chat.completion.chunk","id":"37a1bcef","model":"anvil-e2e-qwen","choices":[{"index":0,"finish_reason":null,"delta":{"content":"Hello"}}],"service_tier":"default"}"#;
        assert_eq!(delta_text(localai), Some(("Hello".into(), "".into())));
    }

    #[test]
    fn content_is_text_or_openai_parts() {
        let plain: ChatMessage = serde_json::from_str(r#"{"role":"user","content":"Hi"}"#).unwrap();
        assert_eq!(plain.content, MessageContent::Text("Hi".into()));
        let rich: ChatMessage = serde_json::from_str(
            r#"{"role":"user","content":[{"type":"text","text":"What is this?"},{"type":"image_url","image_url":{"url":"data:image/png;base64,AAA"}}]}"#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(&rich).unwrap(),
            serde_json::json!({"role":"user","content":[{"type":"text","text":"What is this?"},{"type":"image_url","image_url":{"url":"data:image/png;base64,AAA"}}]})
        );
        assert!(check_local_images(std::slice::from_ref(&rich)).is_ok());
        let remote: ChatMessage = serde_json::from_str(r#"{"role":"user","content":[{"type":"image_url","image_url":{"url":"https://example.com/x.png"}}]}"#).unwrap();
        assert!(check_local_images(&[remote]).is_err());
        assert_eq!(serde_json::to_string(&ChatMessage { role: "system".into(), content: "x".into() }).unwrap(), r#"{"role":"system","content":"x"}"#);
    }

    #[test]
    fn model_capabilities() {
        let vlm = parse_lmstudio_caps(r#"{"id":"qwen2.5-vl-7b","type":"vlm","state":"loaded","max_context_length":128000,"loaded_context_length":32768}"#).unwrap();
        assert_eq!((vlm.vision, vlm.context_length), (Some(true), Some(32768)));
        let llm = parse_lmstudio_caps(r#"{"id":"qwen3","type":"llm","max_context_length":40960}"#).unwrap();
        assert_eq!((llm.vision, llm.context_length), (Some(false), Some(40960)));
        assert!(parse_lmstudio_caps(r#"{"error":"not found"}"#).is_none());

        let props = parse_llamacpp_props(r#"{"default_generation_settings":{"n_ctx":65536},"modalities":{"vision":false,"audio":false}}"#).unwrap();
        assert_eq!((props.vision, props.context_length), (Some(false), Some(65536)));
        let old = parse_llamacpp_props(r#"{"default_generation_settings":{"n_ctx":8192}}"#).unwrap();
        assert_eq!(old.vision, None);
        assert!(parse_llamacpp_props("{}").is_none());
        // A llama.cpp router's own /props: n_ctx 0 is a placeholder, never a context of 0.
        let router = r#"{"role":"router","max_instances":4,"models_autoload":true,"model_alias":"llama-server","model_path":"none","default_generation_settings":{"params":{},"n_ctx":0},"build_info":"b12500-abc"}"#;
        assert!(parse_llamacpp_props(router).is_none());
        let zero = parse_llamacpp_props(r#"{"default_generation_settings":{"n_ctx":0},"modalities":{"vision":true}}"#).unwrap();
        assert_eq!((zero.vision, zero.context_length), (Some(true), None));

        let show = parse_ollama_show(r#"{"capabilities":["completion","vision"],"model_info":{"gemma3.context_length":131072}}"#).unwrap();
        assert_eq!((show.vision, show.context_length), (Some(true), Some(131072)));
        assert_eq!(parse_ollama_show(r#"{"capabilities":["completion"]}"#).unwrap().vision, Some(false));

        for id in ["qwen2.5-vl-7b-instruct", "Qwen3-VL-30B-A3B", "llava-v1.6", "gemma-3-12b-it", "pixtral-12b", "internvl3-8b", "SmolVLM2", "minicpm-v-4"] {
            assert!(looks_vision_id(id), "{id}");
        }
        for id in ["qwen3.6-35b-a3b", "local-coder", "llama-3.1-8b", "devstral-small"] {
            assert!(!looks_vision_id(id), "{id}");
        }
        assert_eq!(guess_caps("local-coder").source, "unknown");
    }
}
