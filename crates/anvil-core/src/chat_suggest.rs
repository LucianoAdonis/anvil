//! Suggested replies for the Chat page: after a reply, a second short request asks the model
//! for 3 to 5 things the user might say next, as JSON (`{"suggestions": [...]}`).
//!
//! The request asks for the engine's JSON schema mode (`response_format` with `json_schema`,
//! which LM Studio, llama.cpp, llama-swap, Ollama, vLLM and most OpenAI-compatible servers
//! accept). An engine that refuses the field (HTTP 4xx) is asked again without it. The answer
//! is parsed tolerantly: code fences, thinking blocks and text around the JSON are ignored, a
//! bare array or a bulleted list is accepted, and anything else gives no suggestions.

use std::sync::atomic::AtomicBool;

use crate::chat::{stream_chat_keyed, ChatMessage, MessageContent};
use crate::{Error, Result};

pub const MAX_SUGGESTIONS: usize = 5;
pub const MAX_SUGGESTION_CHARS: usize = 200;
/// Tokens the suggestion request may use: a few short lines.
pub const SUGGEST_MAX_TOKENS: u32 = 240;
/// Characters of each earlier message sent with the request.
const MESSAGE_CHARS: usize = 1500;
/// Messages of the conversation sent (the newest ones).
const MESSAGES: usize = 6;

const INSTRUCTION: &str = "Suggest 3 to 5 short replies the user could send next in this conversation, written as the user, each under 15 words and different from each other (a follow-up question, a request to go deeper, a change of direction). Answer only with JSON: {\"suggestions\": [\"...\", \"...\"]}";

/// The JSON schema of the answer, for engines with structured output.
pub fn schema() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "suggestions": {
                "type": "array",
                "items": { "type": "string", "maxLength": MAX_SUGGESTION_CHARS },
                "minItems": 1,
                "maxItems": MAX_SUGGESTIONS
            }
        },
        "required": ["suggestions"],
        "additionalProperties": false
    })
}

/// Request fields: thinking off, a little variety, and (when `structured`) the JSON schema.
pub fn overrides(structured: bool) -> serde_json::Value {
    let mut o = serde_json::json!({
        "reasoning_effort": "none",
        "chat_template_kwargs": {"enable_thinking": false},
        "temperature": 0.7,
    });
    if structured {
        o["response_format"] = serde_json::json!({
            "type": "json_schema",
            "json_schema": {"name": "reply_suggestions", "strict": true, "schema": schema()}
        });
    }
    o
}

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let mut t: String = s.chars().take(n).collect();
    t.push_str("...");
    t
}

fn text_of(m: &ChatMessage) -> String {
    match &m.content {
        MessageContent::Text(t) => t.clone(),
        MessageContent::Parts(parts) => parts
            .iter()
            .filter_map(|p| match p {
                crate::chat::ContentPart::Text { text } => Some(text.as_str()),
                crate::chat::ContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

/// The messages of a suggestion request: the chat's system prompt (if any), its newest messages
/// as plain text (images dropped, long ones shortened), then the instruction.
pub fn request(conversation: &[ChatMessage]) -> Vec<ChatMessage> {
    let mut out = vec![];
    if let Some(sys) = conversation.first().filter(|m| m.role == "system") {
        out.push(ChatMessage { role: "system".into(), content: clip(&text_of(sys), MESSAGE_CHARS * 2).as_str().into() });
    }
    let talk: Vec<&ChatMessage> = conversation.iter().filter(|m| m.role == "user" || m.role == "assistant").collect();
    let start = talk.len().saturating_sub(MESSAGES);
    for m in &talk[start..] {
        out.push(ChatMessage { role: m.role.clone(), content: clip(&text_of(m), MESSAGE_CHARS).as_str().into() });
    }
    out.push(ChatMessage { role: "user".into(), content: INSTRUCTION.into() });
    out
}

fn strip_thinking(raw: &str) -> String {
    let mut text = raw.to_string();
    while let (Some(a), Some(b)) = (text.find("<think>"), text.find("</think>")) {
        if b < a {
            break;
        }
        text.replace_range(a..b + "</think>".len(), "");
    }
    // An unclosed thinking block: nothing after it is an answer.
    if let Some(a) = text.find("<think>") {
        text.truncate(a);
    }
    text
}

/// The first complete JSON object or array in `text`, by bracket matching (strings respected).
fn first_json(text: &str) -> Option<serde_json::Value> {
    for (start, ch) in text.char_indices() {
        if ch != '{' && ch != '[' {
            continue;
        }
        let mut depth = 0i32;
        let mut in_str = false;
        let mut escaped = false;
        for (i, c) in text[start..].char_indices() {
            if in_str {
                match c {
                    _ if escaped => escaped = false,
                    '\\' => escaped = true,
                    '"' => in_str = false,
                    _ => {}
                }
                continue;
            }
            match c {
                '"' => in_str = true,
                '{' | '[' => depth += 1,
                '}' | ']' => {
                    depth -= 1;
                    if depth == 0 {
                        if let Ok(v) = serde_json::from_str(&text[start..start + i + c.len_utf8()]) {
                            return Some(v);
                        }
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    None
}

fn items(v: &serde_json::Value) -> Option<Vec<String>> {
    let arr = match v {
        serde_json::Value::Array(a) => a,
        serde_json::Value::Object(o) => ["suggestions", "replies", "options", "choices"].iter().find_map(|k| o.get(*k)?.as_array())?,
        _ => return None,
    };
    Some(
        arr.iter()
            .filter_map(|x| match x {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Object(o) => ["text", "reply", "suggestion", "label"].iter().find_map(|k| o.get(*k)?.as_str().map(str::to_string)),
                _ => None,
            })
            .collect(),
    )
}

/// Lines of a bulleted or numbered list ("- x", "* x", "1. x", "2) x"), when every non-empty
/// line is one and there are at least two.
fn list_items(text: &str) -> Option<Vec<String>> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.len() < 2 {
        return None;
    }
    let mut out = vec![];
    for l in lines {
        let rest = if let Some(r) = l.strip_prefix("- ").or_else(|| l.strip_prefix("* ")).or_else(|| l.strip_prefix("\u{2022} ")) {
            r
        } else {
            let digits = l.chars().take_while(char::is_ascii_digit).count();
            let after = &l[digits..];
            if digits == 0 || !(after.starts_with(". ") || after.starts_with(") ")) {
                return None;
            }
            &after[2..]
        };
        out.push(rest.to_string());
    }
    Some(out)
}

fn clean(items: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for s in items {
        let quotes = |c: char| matches!(c, '"' | '\'' | '`' | '\u{201c}' | '\u{201d}') || c.is_whitespace();
        let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
        let t = t.trim_matches(quotes).to_string();
        if t.is_empty() || out.iter().any(|x| x.eq_ignore_ascii_case(&t)) {
            continue;
        }
        out.push(clip(&t, MAX_SUGGESTION_CHARS - 3));
        if out.len() == MAX_SUGGESTIONS {
            break;
        }
    }
    out
}

/// Suggested replies from a model's answer, at most five, trimmed and without duplicates.
/// `None` when nothing usable is in it (the app then shows no suggestions).
pub fn parse(raw: &str) -> Option<Vec<String>> {
    let text = strip_thinking(raw);
    let found = match first_json(&text) {
        Some(v) => items(&v)?,
        None => list_items(&text.replace("```", ""))?,
    };
    let out = clean(found);
    (!out.is_empty()).then_some(out)
}

/// Whether an error from the engine means it refused the request's shape (so a plain retry may
/// work), not that it is down.
pub fn refused_shape(e: &Error) -> bool {
    match e {
        Error::Http(m) => m.starts_with("HTTP 4") && !m.starts_with("HTTP 401") && !m.starts_with("HTTP 403") && !m.starts_with("HTTP 404"),
        _ => false,
    }
}

/// Ask the model for suggested replies. `structured` tries the JSON schema mode first; an engine
/// that refuses it is asked again without. An answer with nothing usable is an error.
pub async fn suggest(base_url: &str, api_key: Option<&str>, model: &str, conversation: &[ChatMessage], structured: bool, cancel: &AtomicBool) -> Result<Vec<String>> {
    let messages = request(conversation);
    let mut text = String::new();
    let first = stream_chat_keyed(base_url, api_key, model, &messages, &overrides(structured), SUGGEST_MAX_TOKENS, cancel, |c, _| text.push_str(c)).await;
    match first {
        Err(e) if structured && refused_shape(&e) => {
            text.clear();
            stream_chat_keyed(base_url, api_key, model, &messages, &overrides(false), SUGGEST_MAX_TOKENS, cancel, |c, _| text.push_str(c)).await?;
        }
        Err(e) => return Err(e),
        Ok(stats) if stats.finish_reason.as_deref() == Some("cancelled") => return Err(Error::Invalid("cancelled".into())),
        Ok(_) => {}
    }
    parse(&text).ok_or_else(|| Error::Invalid("the model did not suggest usable replies".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_clean_json() {
        assert_eq!(parse(r#"{"suggestions":["Tell me more","Show an example","What about q4_0?"]}"#).unwrap(), ["Tell me more", "Show an example", "What about q4_0?"]);
    }

    #[test]
    fn parses_fenced_and_wrapped_json() {
        let raw = "Sure! Here are some ideas:\n```json\n{\n  \"suggestions\": [\"Why is that?\", \"Give me a table\"]\n}\n```\nHope that helps.";
        assert_eq!(parse(raw).unwrap(), ["Why is that?", "Give me a table"]);
        let thinking = "<think>The user might want {braces} here</think>{\"suggestions\":[\"Go on\"]}";
        assert_eq!(parse(thinking).unwrap(), ["Go on"]);
        assert_eq!(parse(r#"["One", "Two"]"#).unwrap(), ["One", "Two"]);
        assert_eq!(parse(r#"{"replies":[{"text":"Object item"}, 3, "Plain"]}"#).unwrap(), ["Object item", "Plain"]);
        // Braces inside strings do not end the object early.
        assert_eq!(parse(r#"{"suggestions":["Use {placeholders}", "Print ] brackets"]}"#).unwrap(), ["Use {placeholders}", "Print ] brackets"]);
    }

    #[test]
    fn falls_back_to_a_list_and_gives_up_cleanly() {
        assert_eq!(parse("1. First idea\n2) Second idea\n").unwrap(), ["First idea", "Second idea"]);
        assert_eq!(parse("- a\n- b").unwrap(), ["a", "b"]);
        assert!(parse("I think you could ask about the cache.").is_none());
        assert!(parse("").is_none());
        assert!(parse(r#"{"suggestions": []}"#).is_none());
        assert!(parse(r#"{"other": ["x"]}"#).is_none());
        assert!(parse(r#"{"suggestions": ["unterminated"#).is_none());
        assert!(parse("<think>still thinking {\"suggestions\":[\"x\"]}").is_none(), "an unclosed thinking block is not an answer");
    }

    #[test]
    fn cleans_items() {
        let raw = r#"{"suggestions":["  \"Quoted\"  ", "quoted", "", "Two   spaces", "c", "d", "e", "f"]}"#;
        assert_eq!(parse(raw).unwrap(), ["Quoted", "Two spaces", "c", "d", "e"]);
        let long = format!(r#"{{"suggestions":["{}"]}}"#, "x".repeat(500));
        let got = parse(&long).unwrap();
        assert!(got[0].chars().count() <= MAX_SUGGESTION_CHARS && got[0].ends_with("..."));
    }

    #[test]
    fn request_is_short_and_ends_with_the_instruction() {
        let mut convo = vec![ChatMessage { role: "system".into(), content: "Be brief.".into() }];
        for i in 0..10 {
            convo.push(ChatMessage { role: if i % 2 == 0 { "user" } else { "assistant" }.into(), content: format!("m{i} {}", "y".repeat(3000)).as_str().into() });
        }
        let r = request(&convo);
        assert_eq!(r.len(), 1 + MESSAGES + 1);
        assert_eq!(r[0].role, "system");
        assert_eq!(r.last().unwrap().role, "user");
        assert!(text_of(r.last().unwrap()).contains("\"suggestions\""));
        assert!(text_of(&r[1]).starts_with("m4"), "only the newest messages");
        assert!(r.iter().all(|m| text_of(m).chars().count() <= MESSAGE_CHARS * 2 + 3));
    }

    #[test]
    fn overrides_turn_thinking_off_and_ask_for_the_schema() {
        let o = overrides(true);
        assert_eq!(o["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(o["response_format"]["type"], "json_schema");
        assert_eq!(o["response_format"]["json_schema"]["schema"]["required"][0], "suggestions");
        assert!(overrides(false).get("response_format").is_none());
        assert!(refused_shape(&Error::Http("HTTP 400 Bad Request: response_format".into())));
        assert!(!refused_shape(&Error::Http("HTTP 500: boom".into())));
        assert!(!refused_shape(&Error::Http("HTTP 401: key".into())));
    }
}
