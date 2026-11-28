//! Parse one line of an OpenAI-compatible streaming response (`text/event-stream`).

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    /// `completion_tokens_details.reasoning_tokens` when the server reports it.
    pub reasoning_tokens: Option<u64>,
}

/// llama.cpp's per-request `timings` object.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineTimings {
    pub prompt_n: u64,
    pub prompt_ms: f64,
    pub predicted_n: u64,
    pub predicted_ms: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Chunk {
    /// Characters of visible answer text in this chunk (`choices[0].delta.content`).
    pub content_chars: usize,
    /// Characters of reasoning text (`choices[0].delta.reasoning_content` or `delta.reasoning`).
    pub reasoning_chars: usize,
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
    todo!("delegated: see tests")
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
    fn final_chunk_with_usage_and_timings() {
        let line = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":256,\"completion_tokens_details\":{\"reasoning_tokens\":0}},\"timings\":{\"prompt_n\":120,\"prompt_ms\":35.5,\"predicted_n\":256.0,\"predicted_ms\":1180.25}}\r";
        let SseEvent::Chunk(c) = parse_sse_line(line) else { panic!() };
        assert_eq!(c.finish_reason.as_deref(), Some("stop"));
        assert_eq!(c.usage, Some(Usage { prompt_tokens: 120, completion_tokens: 256, reasoning_tokens: Some(0) }));
        assert_eq!(c.timings, Some(EngineTimings { prompt_n: 120, prompt_ms: 35.5, predicted_n: 256, predicted_ms: 1180.25 }));
    }

    #[test]
    fn usage_only_chunk() {
        let SseEvent::Chunk(c) = parse_sse_line(r#"data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":7}}"#) else { panic!() };
        assert_eq!(c.usage, Some(Usage { prompt_tokens: 5, completion_tokens: 7, reasoning_tokens: None }));
        let SseEvent::Chunk(c) = parse_sse_line(r#"data: {"usage":{"prompt_tokens":5}}"#) else { panic!() };
        assert_eq!(c.usage, None);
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
