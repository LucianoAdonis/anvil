//! Suggested replies for the Chat page: after a reply, a second short request asks the model
//! for things the user might say next, as JSON (`{"suggestions": [...]}`). How many (2 to 8),
//! how long and in what style come from `SuggestOptions`; "More" asks again with the ones
//! already shown, so the new ones differ.
//!
//! The request asks for the engine's JSON schema mode (`response_format` with `json_schema`,
//! which LM Studio, llama.cpp, llama-swap, Ollama, vLLM and most OpenAI-compatible servers
//! accept). An engine that refuses the field (HTTP 4xx) is asked again without it. The answer
//! is parsed tolerantly: code fences, thinking blocks and text around the JSON are ignored, a
//! bare array or a bulleted list is accepted, and anything else gives no suggestions.

use std::sync::atomic::AtomicBool;

use crate::chat::{stream_chat_keyed, ChatMessage, MessageContent};
use crate::chats::{SuggestOptions, MAX_SUGGEST_COUNT};
use crate::{Error, Result};

/// Suggestions kept on one reply: a full set plus one "More".
pub const MAX_SUGGESTIONS: usize = 2 * MAX_SUGGEST_COUNT as usize;
pub const MAX_SUGGESTION_CHARS: usize = 200;
/// Earlier suggestions passed back with "More", at most.
const MAX_EXCLUDE: usize = MAX_SUGGESTIONS;
/// Characters of each earlier message sent with the request.
const MESSAGE_CHARS: usize = 1500;
/// Messages of the conversation sent (the newest ones).
const MESSAGES: usize = 6;

/// How many suggestions a request asks for: the options' count, kept to 2..=8.
pub fn wanted(o: &SuggestOptions) -> usize {
    o.count.clamp(crate::chats::MIN_SUGGEST_COUNT, MAX_SUGGEST_COUNT) as usize
}

/// Tokens the suggestion request may use: enough for `count` replies of the chosen length.
pub fn max_tokens(o: &SuggestOptions) -> u32 {
    let each = match o.length.as_str() {
        "sentence" => 45,
        "mixed" => 35,
        _ => 22,
    };
    80 + each * wanted(o) as u32
}

/// The instruction that ends a suggestion request, from the options and the suggestions already
/// shown (which the new ones must not repeat).
pub fn instruction(o: &SuggestOptions, exclude: &[String]) -> String {
    let n = wanted(o);
    let mut t = format!("Suggest exactly {n} replies the user could send next in this conversation, written as the user.");
    t.push(' ');
    t.push_str(match o.length.as_str() {
        "sentence" => "Write each one as a full sentence, under 30 words.",
        "mixed" => "Mix short phrases with full sentences, each under 30 words.",
        _ => "Keep each one short, under 10 words.",
    });
    t.push(' ');
    t.push_str(match o.style.as_str() {
        "questions" => "Make every one a question the user could ask.",
        "actions" => "Make every one something the user asks for or decides, not a question.",
        "in_character" => "Write them in character, as the user's side of the story or roleplay: what they say or do next, never a comment about the story itself. Give real choices that lead different ways.",
        _ => "Make them clearly different from each other: a follow-up question, a request to go deeper, a change of direction.",
    });
    let shown: Vec<String> = exclude.iter().map(|x| x.trim()).filter(|x| !x.is_empty()).take(MAX_EXCLUDE).map(|x| clip(x, MAX_SUGGESTION_CHARS)).collect();
    if !shown.is_empty() {
        let list = serde_json::to_string(&shown).unwrap_or_default();
        t.push_str(&format!(" These were already offered; suggest different ones: {list}."));
    }
    let own = o.instruction.trim();
    if !own.is_empty() {
        t.push_str(&format!(" Also follow this: {}", clip(own, crate::chats::MAX_SUGGEST_INSTRUCTION)));
    }
    t.push_str(" Answer only with JSON: {\"suggestions\": [\"...\", \"...\"]}");
    t
}

/// The JSON schema of the answer, for engines with structured output.
pub fn schema(count: usize) -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "suggestions": {
                "type": "array",
                "items": { "type": "string", "maxLength": MAX_SUGGESTION_CHARS },
                "minItems": 1,
                "maxItems": count
            }
        },
        "required": ["suggestions"],
        "additionalProperties": false
    })
}

/// Request fields: thinking off, a little variety, and (when `structured`) the JSON schema.
pub fn overrides(structured: bool, count: usize) -> serde_json::Value {
    let mut o = serde_json::json!({
        "reasoning_effort": "none",
        "chat_template_kwargs": {"enable_thinking": false},
        "temperature": 0.7,
    });
    if structured {
        o["response_format"] = serde_json::json!({
            "type": "json_schema",
            "json_schema": {"name": "reply_suggestions", "strict": true, "schema": schema(count)}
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
pub fn request(conversation: &[ChatMessage], o: &SuggestOptions, exclude: &[String]) -> Vec<ChatMessage> {
    let mut out = vec![];
    if let Some(sys) = conversation.first().filter(|m| m.role == "system") {
        out.push(ChatMessage { role: "system".into(), content: clip(&text_of(sys), MESSAGE_CHARS * 2).as_str().into() });
    }
    let talk: Vec<&ChatMessage> = conversation.iter().filter(|m| m.role == "user" || m.role == "assistant").collect();
    let start = talk.len().saturating_sub(MESSAGES);
    for m in &talk[start..] {
        out.push(ChatMessage { role: m.role.clone(), content: clip(&text_of(m), MESSAGE_CHARS).as_str().into() });
    }
    out.push(ChatMessage { role: "user".into(), content: instruction(o, exclude).as_str().into() });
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
    }
    out
}

/// Suggested replies from a model's answer, at most `max`, trimmed, without duplicates and
/// without any in `exclude` (already shown). `None` when nothing usable is in it (the app then
/// shows no suggestions).
pub fn parse_for(raw: &str, max: usize, exclude: &[String]) -> Option<Vec<String>> {
    let text = strip_thinking(raw);
    let found = match first_json(&text) {
        Some(v) => items(&v)?,
        None => list_items(&text.replace("```", ""))?,
    };
    let mut out = clean(found);
    out.retain(|x| !exclude.iter().any(|e| e.trim().eq_ignore_ascii_case(x)));
    out.truncate(max.clamp(1, MAX_SUGGESTIONS));
    (!out.is_empty()).then_some(out)
}

/// `parse_for` with the default count and nothing excluded.
pub fn parse(raw: &str) -> Option<Vec<String>> {
    parse_for(raw, wanted(&SuggestOptions::default()).max(5), &[])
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
#[allow(clippy::too_many_arguments)]
pub async fn suggest(base_url: &str, api_key: Option<&str>, model: &str, conversation: &[ChatMessage], options: &SuggestOptions, exclude: &[String], structured: bool, cancel: &AtomicBool) -> Result<Vec<String>> {
    let messages = request(conversation, options, exclude);
    let n = wanted(options);
    let tokens = max_tokens(options);
    let mut text = String::new();
    let first = stream_chat_keyed(base_url, api_key, model, &messages, &overrides(structured, n), tokens, cancel, |c, _| text.push_str(c)).await;
    match first {
        Err(e) if structured && refused_shape(&e) => {
            text.clear();
            stream_chat_keyed(base_url, api_key, model, &messages, &overrides(false, n), tokens, cancel, |c, _| text.push_str(c)).await?;
        }
        Err(e) => return Err(e),
        Ok(stats) if stats.finish_reason.as_deref() == Some("cancelled") => return Err(Error::Invalid("cancelled".into())),
        Ok(_) => {}
    }
    parse_for(&text, n, exclude).ok_or_else(|| Error::Invalid("the model did not suggest usable replies".into()))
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
        assert_eq!(parse_for(raw, 2, &[]).unwrap(), ["Quoted", "Two spaces"], "capped at the count asked for");
        assert_eq!(parse_for(raw, 8, &["two spaces".into(), "C".into()]).unwrap(), ["Quoted", "d", "e", "f"], "already shown ones are dropped");
        assert!(parse_for(r#"["Same"]"#, 4, &["same".into()]).is_none(), "nothing new is no suggestions");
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
        let r = request(&convo, &SuggestOptions::default(), &[]);
        assert_eq!(r.len(), 1 + MESSAGES + 1);
        assert_eq!(r[0].role, "system");
        assert_eq!(r.last().unwrap().role, "user");
        assert!(text_of(r.last().unwrap()).contains("\"suggestions\""));
        assert!(text_of(&r[1]).starts_with("m4"), "only the newest messages");
        assert!(r.iter().all(|m| text_of(m).chars().count() <= MESSAGE_CHARS * 2 + 3));
    }

    #[test]
    fn overrides_turn_thinking_off_and_ask_for_the_schema() {
        let o = overrides(true, 6);
        assert_eq!(o["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(o["response_format"]["type"], "json_schema");
        assert_eq!(o["response_format"]["json_schema"]["schema"]["required"][0], "suggestions");
        assert_eq!(o["response_format"]["json_schema"]["schema"]["properties"]["suggestions"]["maxItems"], 6);
        assert!(overrides(false, 3).get("response_format").is_none());
        assert!(refused_shape(&Error::Http("HTTP 400 Bad Request: response_format".into())));
        assert!(!refused_shape(&Error::Http("HTTP 500: boom".into())));
        assert!(!refused_shape(&Error::Http("HTTP 401: key".into())));
    }

    #[test]
    fn instruction_follows_the_options() {
        let o = |count: u8, length: &str, style: &str, own: &str| SuggestOptions { count, length: length.into(), style: style.into(), instruction: own.into() };
        let t = instruction(&SuggestOptions::default(), &[]);
        assert!(t.contains("exactly 3 replies") && t.contains("under 10 words") && t.contains("different from each other") && t.ends_with("]}"));
        let t = instruction(&o(6, "sentence", "questions", ""), &[]);
        assert!(t.contains("exactly 6") && t.contains("full sentence") && t.contains("question"));
        let t = instruction(&o(4, "mixed", "in_character", "Use second person."), &["Draw my sword".into(), " ".into()]);
        assert!(t.contains("in character") && t.contains("Mix short phrases"));
        assert!(t.contains(r#"["Draw my sword"]"#), "already shown ones are listed, blanks dropped: {t}");
        assert!(t.contains("Also follow this: Use second person."));
        assert!(instruction(&o(4, "short", "actions", ""), &[]).contains("not a question"));
        // Counts outside 2..=8 are kept in range; token budgets grow with count and length.
        assert!(instruction(&o(40, "short", "varied", ""), &[]).contains("exactly 8"));
        assert!(max_tokens(&o(8, "sentence", "varied", "")) > max_tokens(&o(3, "short", "varied", "")));
        let r = request(&[ChatMessage { role: "user".into(), content: "hi".into() }], &o(5, "short", "varied", ""), &[]);
        assert!(text_of(r.last().unwrap()).contains("exactly 5"));
    }
}
