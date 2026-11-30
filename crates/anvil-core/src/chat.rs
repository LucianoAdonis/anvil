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
    pub content: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ChatStats {
    pub ttft_s: Option<f64>,
    pub seconds: f64,
    pub completion_tokens: Option<u64>,
    /// completion tokens (reported, else chars / 4) over the time after the first token.
    pub tokens_per_s: Option<f64>,
    pub finish_reason: Option<String>,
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
    let client = reqwest::Client::builder().timeout(Duration::from_secs(1800)).no_proxy().build()?;
    let started = Instant::now();
    let resp = client.post(format!("{}/v1/chat/completions", base_url.trim_end_matches('/'))).json(&body).send().await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(Error::Http(format!("HTTP {status}: {}", text.chars().take(300).collect::<String>())));
    }
    let mut stats = ChatStats::default();
    let mut chars = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    'outer: while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            stats.finish_reason = Some("cancelled".into());
            break;
        }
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
                on_delta(&c, &r);
            }
            if let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(data.trim_start()) {
                    if let Some(n) = v["usage"]["completion_tokens"].as_u64() {
                        stats.completion_tokens = Some(n);
                    }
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
}
