//! Did the model actually think? Detected from what the server sent back, never from what was
//! asked for.
//!
//! The reason this exists: an engine can force thinking on even when the request switched it off
//! (LM Studio's Bionic agent app did on the reference PC). A run that asked for "off" but got
//! thinking is a different workload, and comparing it with a real "off" run measures thinking,
//! not the engine. Four signals are read, any one of them counts:
//!
//! - `reasoning_field`: text in `delta.reasoning_content` / `delta.reasoning` (or `message.*`).
//! - `think_tags`: a `<think>...</think>` block inside the visible content (also a lone
//!   `</think>`, which templates that open the block in the prompt produce).
//! - `reasoning_tokens`: `usage.completion_tokens_details.reasoning_tokens` above zero.
//! - `hidden_tokens`: the server counted far more completion tokens than the text it streamed
//!   (more than twice the estimate plus 64), so it generated text it did not show.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub const SIGNAL_REASONING_FIELD: &str = "reasoning_field";
pub const SIGNAL_THINK_TAGS: &str = "think_tags";
pub const SIGNAL_REASONING_TOKENS: &str = "reasoning_tokens";
pub const SIGNAL_HIDDEN_TOKENS: &str = "hidden_tokens";

/// What one request showed. Character counts are Unicode scalar values.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ThinkingSignals {
    /// Characters in reasoning fields.
    pub reasoning_chars: usize,
    /// Characters inside `<think>` blocks of the content.
    pub think_tag_chars: usize,
    /// Characters of the answer (content outside think blocks).
    pub answer_chars: usize,
    /// From usage, when reported.
    pub reasoning_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
}

/// The signals that fired for one request, in a fixed order. Empty means no thinking was seen.
pub fn detect(s: &ThinkingSignals) -> Vec<String> {
    let mut out = Vec::new();
    if s.reasoning_chars > 0 {
        out.push(SIGNAL_REASONING_FIELD.to_string());
    }
    if s.think_tag_chars > 0 {
        out.push(SIGNAL_THINK_TAGS.to_string());
    }
    if s.reasoning_tokens.unwrap_or(0) > 0 {
        out.push(SIGNAL_REASONING_TOKENS.to_string());
    }
    if let Some(ct) = s.completion_tokens {
        let shown = s.reasoning_chars + s.think_tag_chars + s.answer_chars;
        let estimate = shown.div_ceil(4) as u64;
        if ct > estimate * 2 + 64 {
            out.push(SIGNAL_HIDDEN_TOKENS.to_string());
        }
    }
    out
}

/// Streaming splitter for `<think>` blocks in content. Tags may arrive split across chunks.
#[derive(Debug, Default, Clone)]
pub struct ThinkScanner {
    inside: bool,
    seen_open: bool,
    pending: String,
    /// Answer characters so far.
    pub answer_chars: usize,
    /// Thinking characters so far.
    pub think_chars: usize,
}

const OPEN: &str = "<think>";
const CLOSE: &str = "</think>";

/// Length of the longest suffix of `s` that is a proper prefix of `tag` (a tag that may continue).
fn partial_tag_suffix(s: &str, tag: &str) -> usize {
    for n in (1..tag.len()).rev() {
        if s.len() >= n && s.is_char_boundary(s.len() - n) && tag.starts_with(&s[s.len() - n..]) {
            return n;
        }
    }
    0
}

impl ThinkScanner {
    pub fn feed(&mut self, text: &str) {
        let mut buf = std::mem::take(&mut self.pending);
        buf.push_str(text);
        let mut rest: &str = &buf;
        loop {
            if self.inside {
                if let Some(i) = rest.find(CLOSE) {
                    self.think_chars += rest[..i].chars().count();
                    self.inside = false;
                    rest = &rest[i + CLOSE.len()..];
                    continue;
                }
                let keep = partial_tag_suffix(rest, CLOSE);
                self.think_chars += rest[..rest.len() - keep].chars().count();
                self.pending = rest[rest.len() - keep..].to_string();
                return;
            }
            let open = rest.find(OPEN);
            let close = rest.find(CLOSE);
            match (open, close) {
                // A closing tag with no opening one: the template opened the block in the prompt,
                // so everything streamed before it was thinking.
                (o, Some(c)) if !self.seen_open && o.is_none_or(|o| c < o) => {
                    let before = rest[..c].chars().count();
                    self.think_chars += self.answer_chars + before;
                    self.answer_chars = 0;
                    self.seen_open = true;
                    rest = &rest[c + CLOSE.len()..];
                }
                (Some(o), _) => {
                    self.answer_chars += rest[..o].chars().count();
                    self.inside = true;
                    self.seen_open = true;
                    rest = &rest[o + OPEN.len()..];
                }
                _ => {
                    let keep = partial_tag_suffix(rest, OPEN).max(if self.seen_open { 0 } else { partial_tag_suffix(rest, CLOSE) });
                    self.answer_chars += rest[..rest.len() - keep].chars().count();
                    self.pending = rest[rest.len() - keep..].to_string();
                    return;
                }
            }
        }
    }

    /// Flush text held back as a possible tag start.
    pub fn finish(&mut self) {
        let p = std::mem::take(&mut self.pending);
        if self.inside {
            self.think_chars += p.chars().count();
        } else {
            self.answer_chars += p.chars().count();
        }
    }
}

/// Remove `<think>` blocks (and anything before a lone `</think>`) from a complete answer.
/// Returns the answer text and the number of thinking characters removed.
pub fn strip_think(text: &str) -> (String, usize) {
    let mut think = 0usize;
    let mut s = text.to_string();
    if let Some(c) = s.find(CLOSE) {
        let o = s.find(OPEN);
        if o.is_none_or(|o| c < o) {
            think += s[..c].chars().count();
            s = s[c + CLOSE.len()..].to_string();
        }
    }
    let mut out = String::new();
    let mut rest = s.as_str();
    while let Some(o) = rest.find(OPEN) {
        out.push_str(&rest[..o]);
        let after = &rest[o + OPEN.len()..];
        match after.find(CLOSE) {
            Some(c) => {
                think += after[..c].chars().count();
                rest = &after[c + CLOSE.len()..];
            }
            None => {
                think += after.chars().count();
                rest = "";
            }
        }
    }
    out.push_str(rest);
    (out.trim().to_string(), think)
}

/// Thinking as seen across all requests of a result.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ThinkingObserved {
    /// "off" (no request thought), "on" (every request did), "mixed", or "unknown" (no requests).
    pub state: String,
    pub requests: u32,
    /// Requests in which at least one signal fired.
    pub thinking_requests: u32,
    pub reasoning_tokens: u64,
    pub reasoning_chars: u64,
    /// How many requests each signal fired in.
    pub signals: BTreeMap<String, u32>,
}

/// Fold per-request signal lists (from [`detect`]) and their raw counts into one observation.
pub fn observe<'a>(requests: impl IntoIterator<Item = (&'a [String], u64, u64)>) -> ThinkingObserved {
    let mut o = ThinkingObserved::default();
    for (signals, reasoning_tokens, reasoning_chars) in requests {
        o.requests += 1;
        if !signals.is_empty() {
            o.thinking_requests += 1;
        }
        for s in signals {
            *o.signals.entry(s.clone()).or_default() += 1;
        }
        o.reasoning_tokens += reasoning_tokens;
        o.reasoning_chars += reasoning_chars;
    }
    o.state = state_of(o.requests, o.thinking_requests).to_string();
    o
}

pub fn state_of(requests: u32, thinking: u32) -> &'static str {
    if requests == 0 {
        "unknown"
    } else if thinking == 0 {
        "off"
    } else if thinking == requests {
        "on"
    } else {
        "mixed"
    }
}

/// Requested off, but the model thought anyway: the engine forced it.
pub fn forced_by_engine(requested: &str, observed: Option<&ThinkingObserved>) -> bool {
    requested == "off" && observed.is_some_and(|o| o.state == "on" || o.state == "mixed")
}

/// A sentence for the result's notes, or None when what was asked is what happened.
pub fn mismatch_note(requested: &str, observed: Option<&ThinkingObserved>) -> Option<String> {
    let o = observed?;
    if forced_by_engine(requested, Some(o)) {
        return Some(format!(
            "thinking forced by engine: requested off, but the model thought in {} of {} requests ({}). Do not compare this run with a thinking-off run",
            o.thinking_requests,
            o.requests,
            o.signals.keys().cloned().collect::<Vec<_>>().join(", ")
        ));
    }
    if requested == "on" && o.state == "off" {
        return Some(format!("thinking was requested on, but none of {} requests showed any thinking", o.requests));
    }
    None
}

/// The thinking state to compare by: observed when known, otherwise requested.
pub fn effective(requested: &str, observed: Option<&ThinkingObserved>) -> String {
    match observed {
        Some(o) if o.state != "unknown" => o.state.clone(),
        _ => requested.to_string(),
    }
}

/// Request body fields that ask for a thinking state ("default" sends nothing).
pub fn overrides(thinking: &str) -> serde_json::Value {
    match thinking {
        "off" => serde_json::json!({"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}}),
        "on" => serde_json::json!({"chat_template_kwargs":{"enable_thinking":true}}),
        _ => serde_json::json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Read a whole SSE body the way the runner does and return its signals.
    fn signals_of_stream(body: &str) -> Vec<String> {
        use crate::bench::sse::{parse_sse_line, SseEvent};
        let mut s = ThinkingSignals::default();
        let mut content = String::new();
        for line in body.lines() {
            if let SseEvent::Chunk(c) = parse_sse_line(line) {
                s.reasoning_chars += c.reasoning_chars;
                content.push_str(&c.content);
                if let Some(u) = c.usage {
                    s.completion_tokens = Some(u.completion_tokens);
                    s.reasoning_tokens = u.reasoning_tokens;
                }
            }
        }
        let (answer, think) = strip_think(&content);
        s.answer_chars = answer.chars().count();
        s.think_tag_chars = think;
        detect(&s)
    }

    #[test]
    fn mlx_lm_streams_reasoning_in_its_own_field() {
        // Shapes from mlx_lm/server.py 0.32.2 (generate_response, completion_usage_response):
        // `delta.reasoning`, a `: keepalive` comment while the prompt is processed, and a
        // usage chunk with `"choices": []` when `stream_options.include_usage` is set.
        let forced = signals_of_stream(include_str!("../../tests/fixtures/mlx/chat_stream_thinking.sse"));
        assert_eq!(forced, vec![SIGNAL_REASONING_FIELD.to_string()]);
        let o = observe([(forced.as_slice(), 0, 34)]);
        assert!(forced_by_engine("off", Some(&o)), "asked off, thought anyway");
        assert!(mismatch_note("off", Some(&o)).unwrap().starts_with("thinking forced by engine"));
        let quiet = signals_of_stream(include_str!("../../tests/fixtures/mlx/chat_stream_no_thinking.sse"));
        assert!(quiet.is_empty(), "{quiet:?}");
        // What Anvil sends for "off" is what mlx_lm.server merges into apply_chat_template.
        assert_eq!(overrides("off")["chat_template_kwargs"]["enable_thinking"], false);
    }

    fn sig(reasoning_chars: usize, think_tag_chars: usize, answer_chars: usize, rt: Option<u64>, ct: Option<u64>) -> ThinkingSignals {
        ThinkingSignals { reasoning_chars, think_tag_chars, answer_chars, reasoning_tokens: rt, completion_tokens: ct }
    }

    #[test]
    fn each_signal_alone() {
        assert!(detect(&sig(0, 0, 400, Some(0), Some(100))).is_empty(), "plain answer");
        assert_eq!(detect(&sig(120, 0, 400, None, None)), vec![SIGNAL_REASONING_FIELD]);
        assert_eq!(detect(&sig(0, 300, 400, None, None)), vec![SIGNAL_THINK_TAGS]);
        assert_eq!(detect(&sig(0, 0, 400, Some(37), None)), vec![SIGNAL_REASONING_TOKENS]);
        // 400 visible chars ~ 100 tokens; 600 counted means ~500 never shown.
        assert_eq!(detect(&sig(0, 0, 400, None, Some(600))), vec![SIGNAL_HIDDEN_TOKENS]);
        // Small bookkeeping differences (drafting) are not thinking.
        assert!(detect(&sig(0, 0, 400, None, Some(114))).is_empty());
    }

    #[test]
    fn scanner_handles_split_tags() {
        let mut s = ThinkScanner::default();
        for part in ["Hi <th", "ink>let me", " see</th", "ink> answer", " <thin"] {
            s.feed(part);
        }
        s.finish();
        assert_eq!(s.think_chars, "let me see".chars().count());
        assert_eq!(s.answer_chars, "Hi ".len() + " answer".len() + " <thin".len());
    }

    #[test]
    fn scanner_lone_close_tag_means_prompt_opened_block() {
        let mut s = ThinkScanner::default();
        s.feed("reasoning here");
        s.feed("</think>\n\nThe answer");
        s.finish();
        assert_eq!(s.think_chars, "reasoning here".len());
        assert_eq!(s.answer_chars, "\n\nThe answer".len());
    }

    #[test]
    fn scanner_plain_text() {
        let mut s = ThinkScanner::default();
        s.feed("no tags < here > at all");
        s.finish();
        assert_eq!(s.think_chars, 0);
        assert_eq!(s.answer_chars, 23);
    }

    #[test]
    fn strip_think_variants() {
        assert_eq!(strip_think("<think>abc</think> 42"), ("42".to_string(), 3));
        assert_eq!(strip_think("abc</think>42"), ("42".to_string(), 3));
        assert_eq!(strip_think("42"), ("42".to_string(), 0));
        assert_eq!(strip_think("<think>never closed"), ("".to_string(), 12));
    }

    #[test]
    fn observation_states_and_forced() {
        let none: Vec<String> = vec![];
        let r = vec![SIGNAL_REASONING_FIELD.to_string()];
        let off = observe([(none.as_slice(), 0, 0), (none.as_slice(), 0, 0)]);
        assert_eq!(off.state, "off");
        let on = observe([(r.as_slice(), 10, 40), (r.as_slice(), 5, 20)]);
        assert_eq!(on.state, "on");
        assert_eq!(on.reasoning_tokens, 15);
        assert_eq!(on.signals[SIGNAL_REASONING_FIELD], 2);
        let mixed = observe([(r.as_slice(), 0, 4), (none.as_slice(), 0, 0)]);
        assert_eq!(mixed.state, "mixed");
        assert_eq!(observe(std::iter::empty()).state, "unknown");

        assert!(forced_by_engine("off", Some(&on)));
        assert!(forced_by_engine("off", Some(&mixed)));
        assert!(!forced_by_engine("off", Some(&off)));
        assert!(!forced_by_engine("default", Some(&on)));
        assert!(mismatch_note("off", Some(&on)).unwrap().contains("thinking forced by engine"));
        assert!(mismatch_note("on", Some(&off)).unwrap().contains("none of 2"));
        assert_eq!(mismatch_note("off", Some(&off)), None);
        assert_eq!(effective("off", Some(&on)), "on");
        assert_eq!(effective("off", None), "off");
    }
}
