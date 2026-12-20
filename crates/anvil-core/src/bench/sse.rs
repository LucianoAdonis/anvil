//! Parse one line of an OpenAI-compatible streaming response (`text/event-stream`).

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    /// `completion_tokens_details.reasoning_tokens` when the server reports it.
    pub reasoning_tokens: Option<u64>,
    /// `prompt_tokens_details.cached_tokens` when the server reports it (prompt cache reuse).
    #[serde(default)]
    pub cached_tokens: Option<u64>,
}

/// llama.cpp's per-request `timings` object.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineTimings {
    pub prompt_n: u64,
    pub prompt_ms: f64,
    pub predicted_n: u64,
    pub predicted_ms: f64,
    /// Prompt tokens served from llama.cpp's cache (`timings.cache_n`), when reported.
    #[serde(default)]
    pub cache_n: Option<u64>,
    /// Tokens drafted for speculative decoding (`timings.draft_n`), when the server drafted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_n: Option<u64>,
    /// Drafted tokens the model accepted (`timings.draft_n_accepted`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_n_accepted: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Chunk {
    /// Characters of visible answer text in this chunk (`choices[0].delta.content`).
    pub content_chars: usize,
    /// Characters of reasoning text (`choices[0].delta.reasoning_content` or `delta.reasoning`).
    pub reasoning_chars: usize,
    /// The visible answer text itself, kept so `<think>` blocks inside content can be detected.
    #[serde(default)]
    pub content: String,
    pub finish_reason: Option<String>,
    pub usage: Option<Usage>,
    pub timings: Option<EngineTimings>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SseEvent {
    Chunk(Chunk),
    /// `data: [DONE]`
    Done,
    /// The server sent `{"error": ...}`: carries its message (or the raw error JSON as text).
    Error(String),
    /// Blank lines, comments (`:`), `event:`/`id:` lines, and data that is not JSON.
    Ignore,
}

/// Parse a single SSE line (without the trailing newline; a trailing `\r` must be tolerated).
/// Only lines starting with `data:` (optionally followed by one space) carry payloads.
/// Characters are counted with `chars().count()`. `usage` is present only when the chunk has a
/// `usage` object with both token counts; `timings` only when it has `timings` with all four
/// fields (integers may arrive as floats: accept both). A missing or empty `choices` array still
/// yields a `Chunk` (usage-only chunks look like that).
pub fn parse_sse_line(line: &str) -> SseEvent {
    let line = line.strip_suffix('\r').unwrap_or(line);

    if !line.starts_with("data:") {
        return SseEvent::Ignore;
    }

    let payload = line[5..].strip_prefix(' ').unwrap_or(&line[5..]);

    // Handle [DONE]
    if payload == "[DONE]" {
        return SseEvent::Done;
    }

    // Try to parse as JSON
    let json: serde_json::Value = match serde_json::from_str(payload) {
        Ok(v) => v,
        Err(_) => return SseEvent::Ignore,
    };

    // Check for error object
    if let Some(error_val) = json.get("error") {
        let msg = match error_val {
            serde_json::Value::Object(map) => map.get("message").and_then(|v| v.as_str()).unwrap_or(""),
            _ => &payload,
        };
        return SseEvent::Error(msg.to_string());
    }

    // Parse Chunk
    let empty_vec = vec![];
    let choices = json.get("choices").and_then(|c| c.as_array()).unwrap_or(&empty_vec);
    
    let mut content_chars: usize = 0;
    let mut reasoning_chars: usize = 0;
    let mut content_text = String::new();
    let mut finish_reason: Option<String> = None;

    if !choices.is_empty() {
        if let Some(choice) = choices.first() {
            if let Some(delta) = choice.get("delta") {
                // Content
                if let Some(content) = delta.get("content").and_then(|c| c.as_str()) {
                    content_chars = content.chars().count();
                    content_text = content.to_string();
                }

                // Reasoning: check reasoning_content first, then reasoning
                if let Some(reasoning) = delta.get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(|r| r.as_str()) {
                    reasoning_chars = reasoning.chars().count();
                }

                // Finish reason
                finish_reason = choice.get("finish_reason").and_then(|f| f.as_str()).map(String::from);
            }
        }
    }

    // Usage: needs prompt_tokens and completion_tokens
    let usage = json.get("usage").and_then(|u| u.as_object()).map(|u_map| {
        let pt = u_map.get("prompt_tokens");
        let ct = u_map.get("completion_tokens");
        
        match (pt, ct) {
            (Some(serde_json::Value::Number(p)), Some(serde_json::Value::Number(c))) => {
                let p_u64 = p.as_u64();
                let c_u64 = c.as_u64();
                
                if let (Some(p_val), Some(c_val)) = (p_u64, c_u64) {
                    // Check for reasoning_tokens in completion_tokens_details
                    let rt = u_map.get("completion_tokens_details")
                        .and_then(|d| d.as_object())
                        .and_then(|d_map| d_map.get("reasoning_tokens"))
                        .and_then(|r| r.as_u64());

                    let cached = u_map.get("prompt_tokens_details")
                        .and_then(|d| d.get("cached_tokens"))
                        .and_then(|r| r.as_u64());

                    Some(Usage {
                        prompt_tokens: p_val,
                        completion_tokens: c_val,
                        reasoning_tokens: rt,
                        cached_tokens: cached,
                    })
                } else {
                    None
                }
            }
            _ => None,
        }
    }).flatten();

    // Timings: needs all four fields (prompt_n, prompt_ms, predicted_n, predicted_ms)
    let timings = json.get("timings").and_then(|t| t.as_object()).map(|t_map| {
        let pn = t_map.get("prompt_n");
        let pm = t_map.get("prompt_ms");
        let pnn = t_map.get("predicted_n");
        let pmm = t_map.get("predicted_ms");

        match (pn, pm, pnn, pmm) {
            (Some(serde_json::Value::Number(pn_val)), Some(serde_json::Value::Number(pm_val)), 
             Some(serde_json::Value::Number(pnn_val)), Some(serde_json::Value::Number(pmm_val))) => {
                
                let pn_u64 = pn_val.as_u64().or_else(|| pn_val.as_f64().map(|f| f as u64));
                let pnn_u64 = pnn_val.as_u64().or_else(|| pnn_val.as_f64().map(|f| f as u64));

                if let (Some(pn_final), Some(pnn_final)) = (pn_u64, pnn_u64) {
                    Some(EngineTimings {
                        prompt_n: pn_final,
                        prompt_ms: pm_val.as_f64().unwrap_or(0.0),
                        predicted_n: pnn_final,
                        predicted_ms: pmm_val.as_f64().unwrap_or(0.0),
                        cache_n: t_map.get("cache_n").and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64))),
                        draft_n: t_map.get("draft_n").and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64))),
                        draft_n_accepted: t_map.get("draft_n_accepted").and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f as u64))),
                    })
                } else {
                    None
                }
            }
            _ => None,
        }
    }).flatten();

    SseEvent::Chunk(Chunk {
        content_chars,
        reasoning_chars,
        content: content_text,
        finish_reason,
        usage,
        timings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_chunk() {
        let e = parse_sse_line(r#"data: {"id":"x","choices":[{"index":0,"delta":{"content":"héllo"},"finish_reason":null}]}"#);
        let SseEvent::Chunk(c) = e else { panic!("{e:?}") };
        assert_eq!(c.content_chars, 5);
        assert_eq!(c.reasoning_chars, 0);
        assert_eq!(c.finish_reason, None);
        assert_eq!(c.usage, None);
    }

    #[test]
    fn reasoning_both_spellings() {
        let SseEvent::Chunk(a) = parse_sse_line(r#"data: {"choices":[{"delta":{"reasoning_content":"think"}}]}"#) else { panic!() };
        assert_eq!(a.reasoning_chars, 5);
        let SseEvent::Chunk(b) = parse_sse_line(r#"data:{"choices":[{"delta":{"reasoning":"hm"}}]}"#) else { panic!() };
        assert_eq!(b.reasoning_chars, 2);
    }

    #[test]
    fn draft_counts_from_timings() {
        let line = r#"data: {"choices":[],"timings":{"prompt_n":10,"prompt_ms":5,"predicted_n":64,"predicted_ms":200,"draft_n":48,"draft_n_accepted":36}}"#;
        let SseEvent::Chunk(c) = parse_sse_line(line) else { panic!("not a chunk") };
        let t = c.timings.unwrap();
        assert_eq!((t.draft_n, t.draft_n_accepted), (Some(48), Some(36)));
    }

    #[test]
    fn final_chunk_with_usage_and_timings() {
        let line = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":256,\"completion_tokens_details\":{\"reasoning_tokens\":0}},\"timings\":{\"prompt_n\":120,\"prompt_ms\":35.5,\"predicted_n\":256.0,\"predicted_ms\":1180.25}}\r";
        let SseEvent::Chunk(c) = parse_sse_line(line) else { panic!() };
        assert_eq!(c.finish_reason.as_deref(), Some("stop"));
        assert_eq!(c.usage, Some(Usage { prompt_tokens: 120, completion_tokens: 256, reasoning_tokens: Some(0), cached_tokens: None }));
        assert_eq!(c.timings, Some(EngineTimings { prompt_n: 120, prompt_ms: 35.5, predicted_n: 256, predicted_ms: 1180.25, cache_n: None, ..Default::default() }));
    }

    #[test]
    fn usage_only_chunk() {
        let SseEvent::Chunk(c) = parse_sse_line(r#"data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":7}}"#) else { panic!() };
        assert_eq!(c.usage, Some(Usage { prompt_tokens: 5, completion_tokens: 7, reasoning_tokens: None, cached_tokens: None }));
        let SseEvent::Chunk(c) = parse_sse_line(r#"data: {"usage":{"prompt_tokens":5}}"#) else { panic!() };
        assert_eq!(c.usage, None);
    }

    #[test]
    fn content_text_and_cache_counts() {
        let SseEvent::Chunk(c) = parse_sse_line(r#"data: {"choices":[{"delta":{"content":"<think>hm"}}]}"#) else { panic!() };
        assert_eq!(c.content, "<think>hm");
        let line = r#"data: {"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":10,"prompt_tokens_details":{"cached_tokens":850}},"timings":{"prompt_n":50,"prompt_ms":10,"predicted_n":10,"predicted_ms":40,"cache_n":850}}"#;
        let SseEvent::Chunk(c) = parse_sse_line(line) else { panic!() };
        assert_eq!(c.usage.unwrap().cached_tokens, Some(850));
        assert_eq!(c.timings.unwrap().cache_n, Some(850));
    }

    #[test]
    fn done_error_and_noise() {
        assert_eq!(parse_sse_line("data: [DONE]"), SseEvent::Done);
        assert_eq!(parse_sse_line("data: [DONE]\r"), SseEvent::Done);
        assert_eq!(parse_sse_line(r#"data: {"error":{"message":"model not loaded"}}"#), SseEvent::Error("model not loaded".into()));
        assert!(matches!(parse_sse_line(r#"data: {"error":"boom"}"#), SseEvent::Error(m) if m.contains("boom")));
        assert_eq!(parse_sse_line(""), SseEvent::Ignore);
        assert_eq!(parse_sse_line(": keep-alive"), SseEvent::Ignore);
        assert_eq!(parse_sse_line("event: message"), SseEvent::Ignore);
        assert_eq!(parse_sse_line("data: not json"), SseEvent::Ignore);
    }
}
