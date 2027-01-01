//! Saved conversations for the Chat page, with folders and memories, all under the Anvil home:
//!
//! - `chats/<id>.json`: one conversation (messages, attachments, its own settings).
//! - `chats/_library.json`: folders (each with default settings and system prompt) and memories
//!   (notes the user writes, global or per folder, that can be added to the system prompt).
//!
//! Nothing here touches the network; there is no account and no sync. Exports are plain
//! Markdown or JSON (`anvil-chats/1`) written to `<home>/exports/`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const DIR: &str = "chats";
pub const LIBRARY_FILE: &str = "_library.json";
pub const SCHEMA: &str = "anvil-chats/1";
/// One attachment, after base64 for images.
pub const MAX_ATTACHMENT_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_TITLE: usize = 120;
pub const MAX_MEMORY: usize = 4000;
pub const MAX_MEMORIES: usize = 500;
pub const MAX_FOLDERS: usize = 200;

/// Settings a chat or a folder can set. `None` means "inherit": a chat inherits from its folder,
/// a folder from the app defaults (thinking off, all history that fits).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct ChatSettings {
    pub engine_url: Option<String>,
    pub model: Option<String>,
    pub system_prompt: Option<String>,
    pub temperature: Option<f64>,
    /// "off", "on" or "default".
    pub thinking: Option<String>,
    /// Max tokens for each reply.
    pub max_tokens: Option<u32>,
    /// How many recent messages to send; `None` sends everything that fits the context.
    pub history: Option<u32>,
    /// Add enabled memories to the system prompt (`None` is on).
    pub use_memories: Option<bool>,
    /// MCP tools this chat may call (`None`: tools off).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<ChatTools>,
    /// Avatars for this chat only (`None`, or a side left at "default": the app's avatars).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatars: Option<Avatars>,
    /// Nucleus sampling, 0 to 1 (`None`: the engine's).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    /// The context a setup is meant for, in tokens. Only a hint: the engine decides what is loaded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_hint: Option<u32>,
    /// Reading pace: reveal replies at this many tokens per second (0 is off). Display only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pace: Option<f64>,
    /// Ask for suggested replies after each reply.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestions: Option<bool>,
    /// How many suggestions, how long, in what style (`None`: inherit, finally 3 varied short ones).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggest_options: Option<SuggestOptions>,
    /// How replies reach the screen: streamed, or whole after a delay (`None`: inherit, finally streamed).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<Delivery>,
    /// Clicking a suggestion sends it (true) or puts it in the message box (false).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggest_send: Option<bool>,
    /// The chat preset this chat was set up from (`chat_presets`), for display only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    /// A folder on this PC the chat asks about (`source_folder`). Belongs to this machine: left
    /// out of exports, and never taken from an import, so a file from someone else cannot choose
    /// what is read here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_folder: Option<String>,
}

/// Highest reading pace the app offers, in tokens per second.
pub const MAX_PACE: f64 = 200.0;

/// How a reply reaches the screen (docs/CHAT.md, "Delivery"). Display only: the reply is always
/// requested at full speed and saved as it streams.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Delivery {
    /// "stream": shown as it is written (at the reading pace when one is set). "whole": hidden
    /// behind a typing indicator while it is written, then shown complete after a delay.
    pub mode: String,
    /// "fixed": wait `seconds`. "typing": wait as long as typing the reply at
    /// `chars_per_second` takes, kept between `min_seconds` and `max_seconds`.
    pub delay: String,
    pub seconds: f64,
    pub chars_per_second: f64,
    pub min_seconds: f64,
    pub max_seconds: f64,
    /// Split a long reply into one bubble per paragraph, each delivered after its own delay.
    pub split: bool,
}

impl Default for Delivery {
    fn default() -> Self {
        Delivery { mode: "stream".into(), delay: "typing".into(), seconds: 3.0, chars_per_second: 30.0, min_seconds: 1.0, max_seconds: 12.0, split: false }
    }
}

pub const MAX_DELAY_SECONDS: f64 = 300.0;
pub const MAX_TYPING_CPS: f64 = 1000.0;

pub fn validate_delivery(d: &Delivery) -> Result<()> {
    if !matches!(d.mode.as_str(), "stream" | "whole") {
        return Err(Error::Invalid(format!("unknown delivery mode '{}'", d.mode)));
    }
    if !matches!(d.delay.as_str(), "fixed" | "typing") {
        return Err(Error::Invalid(format!("unknown delivery delay '{}'", d.delay)));
    }
    let secs = |v: f64| v.is_finite() && (0.0..=MAX_DELAY_SECONDS).contains(&v);
    if !secs(d.seconds) || !secs(d.min_seconds) || !secs(d.max_seconds) {
        return Err(Error::Invalid(format!("delivery delays must be between 0 and {MAX_DELAY_SECONDS} seconds")));
    }
    if d.min_seconds > d.max_seconds {
        return Err(Error::Invalid("the shortest delivery delay must not be longer than the longest".into()));
    }
    if !d.chars_per_second.is_finite() || !(1.0..=MAX_TYPING_CPS).contains(&d.chars_per_second) {
        return Err(Error::Invalid(format!("the typing speed must be between 1 and {MAX_TYPING_CPS} characters a second")));
    }
    Ok(())
}

/// What suggested replies to ask for (`chat_suggest`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SuggestOptions {
    /// How many to ask for, 2 to 8.
    pub count: u8,
    /// "short" (phrases), "sentence" (full sentences) or "mixed".
    pub length: String,
    /// "varied", "questions", "actions" or "in_character" (for roleplay and stories).
    pub style: String,
    /// The user's own words on how to write them; empty for none.
    pub instruction: String,
}

impl Default for SuggestOptions {
    fn default() -> Self {
        SuggestOptions { count: 3, length: "short".into(), style: "varied".into(), instruction: String::new() }
    }
}

pub const MIN_SUGGEST_COUNT: u8 = 2;
pub const MAX_SUGGEST_COUNT: u8 = 8;
pub const MAX_SUGGEST_INSTRUCTION: usize = 500;

pub fn validate_suggest_options(o: &SuggestOptions) -> Result<()> {
    if !(MIN_SUGGEST_COUNT..=MAX_SUGGEST_COUNT).contains(&o.count) {
        return Err(Error::Invalid(format!("ask for {MIN_SUGGEST_COUNT} to {MAX_SUGGEST_COUNT} suggested replies")));
    }
    if !matches!(o.length.as_str(), "short" | "sentence" | "mixed") {
        return Err(Error::Invalid(format!("unknown suggestion length '{}'", o.length)));
    }
    if !matches!(o.style.as_str(), "varied" | "questions" | "actions" | "in_character") {
        return Err(Error::Invalid(format!("unknown suggestion style '{}'", o.style)));
    }
    if o.instruction.chars().count() > MAX_SUGGEST_INSTRUCTION {
        return Err(Error::Invalid(format!("keep the suggestion instruction under {MAX_SUGGEST_INSTRUCTION} characters")));
    }
    Ok(())
}
pub const MAX_SYSTEM_PROMPT: usize = 20_000;

/// Check the ranges of chat or folder settings before they are stored.
pub fn validate_settings(s: &ChatSettings) -> Result<()> {
    if let Some(t) = s.temperature {
        if !(0.0..=2.0).contains(&t) {
            return Err(Error::Invalid("temperature must be between 0 and 2".into()));
        }
    }
    if let Some(p) = s.top_p {
        if !(0.0..=1.0).contains(&p) {
            return Err(Error::Invalid("top_p must be between 0 and 1".into()));
        }
    }
    if let Some(p) = s.pace {
        if !p.is_finite() || !(0.0..=MAX_PACE).contains(&p) {
            return Err(Error::Invalid(format!("the reading pace must be between 0 (off) and {MAX_PACE} tokens per second")));
        }
    }
    if let Some(t) = &s.thinking {
        if !matches!(t.as_str(), "off" | "on" | "default") {
            return Err(Error::Invalid(format!("unknown thinking setting '{t}'")));
        }
    }
    if let Some(n) = s.max_tokens {
        if n > 1_048_576 {
            return Err(Error::Invalid("max tokens must be at most 1048576".into()));
        }
    }
    if let Some(n) = s.context_hint {
        if n > 4_194_304 {
            return Err(Error::Invalid("the context hint must be at most 4194304 tokens".into()));
        }
    }
    if s.system_prompt.as_ref().is_some_and(|p| p.chars().count() > MAX_SYSTEM_PROMPT) {
        return Err(Error::Invalid(format!("keep the system prompt under {MAX_SYSTEM_PROMPT} characters")));
    }
    if let Some(p) = &s.preset {
        check_id(p)?;
    }
    if let Some(d) = &s.delivery {
        validate_delivery(d)?;
    }
    if let Some(o) = &s.suggest_options {
        validate_suggest_options(o)?;
    }
    if let Some(a) = &s.avatars {
        validate_avatars(a)?;
    }
    Ok(())
}

/// How one side of the conversation is drawn next to its messages.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Avatar {
    /// "default" (the built-in icon), "initials", "emoji" or "image".
    pub kind: String,
    /// Up to two initials, or one emoji.
    pub text: String,
    /// Background colour as `#rrggbb` (empty: the theme's colour).
    pub color: String,
    /// For "image": a small `data:image/...` URL the app made from the picked file. Stored in
    /// `chats/_library.json` (or in the chat), never a path or a link.
    pub image: String,
}

impl Avatar {
    pub fn is_default(&self) -> bool {
        self.kind.is_empty() || self.kind == "default"
    }
}

/// The user's avatar and the assistant's.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Avatars {
    pub user: Avatar,
    pub assistant: Avatar,
}

impl Avatars {
    pub fn is_default(&self) -> bool {
        self.user.is_default() && self.assistant.is_default()
    }
}

/// An avatar image after the app shrinks it; anything larger is refused.
pub const MAX_AVATAR_BYTES: usize = 512 * 1024;

/// Check an avatar before it is stored: a known kind, short text, a `#rrggbb` colour and, for
/// images, an embedded `data:image/` URL within the size limit.
pub fn validate_avatar(a: &Avatar) -> Result<()> {
    match a.kind.as_str() {
        "" | "default" => {}
        "initials" | "emoji" => {
            if a.text.trim().is_empty() || a.text.chars().count() > 8 {
                return Err(Error::Invalid("an avatar needs one emoji or up to two initials".into()));
            }
        }
        "image" => {
            if !a.image.starts_with("data:image/") {
                return Err(Error::Invalid("an avatar image must be embedded, not a path or a link".into()));
            }
            if a.image.len() > MAX_AVATAR_BYTES {
                return Err(Error::Invalid(format!("the avatar image is larger than {} KB", MAX_AVATAR_BYTES / 1024)));
            }
        }
        k => return Err(Error::Invalid(format!("unknown avatar kind '{k}'"))),
    }
    let c = a.color.as_str();
    if !c.is_empty() && !(c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())) {
        return Err(Error::Invalid(format!("'{c}' is not a #rrggbb colour")));
    }
    Ok(())
}

pub fn validate_avatars(a: &Avatars) -> Result<()> {
    validate_avatar(&a.user)?;
    validate_avatar(&a.assistant)
}

/// The tools a chat uses: enabled servers from `<Anvil home>/tools.json` and an optional skill.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct ChatTools {
    pub enabled: bool,
    /// Server ids.
    pub servers: Vec<String>,
    /// Skill id whose prompt is added to the system prompt.
    pub skill: Option<String>,
    /// Model turns per reply before Anvil stops the loop.
    pub max_steps: Option<u32>,
    /// With many tools, send only the ones a step needs (`tools::loadout`). Absent: on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loadout: Option<bool>,
    /// Offer the other skills this chat's servers can run, loaded by name only when the model
    /// asks for one. Absent: on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_on_demand: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Attachment {
    /// "image" (data is a `data:` URL) or "text" (data is the file's text).
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub mime: String,
    pub data: String,
    /// True for text Anvil picked from the chat's folder for this message, not a file the user chose.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_folder: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StoredMessage {
    pub id: String,
    /// "user" or "assistant".
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    /// The model that wrote an assistant message.
    #[serde(default)]
    pub model: Option<String>,
    /// `ChatStats` of the reply, as the engine reported it.
    #[serde(default)]
    pub stats: Option<serde_json::Value>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub created_at: String,
    /// Tool calls made while writing this reply (the tool loop's events), shown inline.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<serde_json::Value>,
    /// The tool loop's own turns for this reply (`LoopOutcome::turns`: calls, results, answer),
    /// sent again with later messages so the model keeps what its tools returned.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_turns: Vec<serde_json::Value>,
    /// Replies the model suggested the user could send next (`chat_suggest`), shown as chips.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub suggestions: Vec<String>,
    /// The reading pace this reply was shown at, in tokens per second (absent: as it streamed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pace: Option<f64>,
    /// Other answers to the same message (`src/lib/answers.ts`), kept when it was asked again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<serde_json::Value>,
}

/// Most other answers kept beside the one a reply shows.
const MAX_VERSIONS: usize = 7;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Chat {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub settings: ChatSettings,
    #[serde(default)]
    pub messages: Vec<StoredMessage>,
}

/// A chat in the list, without its messages.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ChatSummary {
    pub id: String,
    pub title: String,
    pub folder_id: Option<String>,
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
    pub messages: usize,
    pub model: Option<String>,
    /// Text around the first match when listing with a query.
    pub snippet: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Folder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub settings: ChatSettings,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Memory {
    pub id: String,
    pub text: String,
    /// `None` applies to every chat; otherwise to chats in that folder.
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Library {
    #[serde(default)]
    pub folders: Vec<Folder>,
    #[serde(default)]
    pub memories: Vec<Memory>,
    /// The app-wide avatars (a chat can override them in its settings).
    #[serde(default, skip_serializing_if = "Avatars::is_default")]
    pub avatars: Avatars,
}

/// The JSON export and import format.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Bundle {
    pub schema: String,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub chats: Vec<Chat>,
    #[serde(default)]
    pub folders: Vec<Folder>,
    #[serde(default)]
    pub memories: Vec<Memory>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ImportOutcome {
    pub chats: usize,
    pub folders: usize,
    pub memories: usize,
    /// Chats that got a new id because one with the same id already exists (nothing is overwritten).
    pub renamed: usize,
}

pub fn dir(root: &Path) -> PathBuf {
    root.join(DIR)
}

pub fn library_path(root: &Path) -> PathBuf {
    dir(root).join(LIBRARY_FILE)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Ids name files, so they are letters, digits and `-` only (1 to 64 characters).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn check_id(id: &str) -> Result<()> {
    if valid_id(id) {
        Ok(())
    } else {
        Err(Error::Invalid(format!("'{id}' is not a valid chat id")))
    }
}

pub fn chat_path(dir: &Path, id: &str) -> Result<PathBuf> {
    check_id(id)?;
    Ok(dir.join(format!("{id}.json")))
}

/// A chat title from the first user message: its first line, whitespace collapsed, at most 60
/// characters (cut at a word when possible).
pub fn title_from(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return "New chat".into();
    }
    if line.chars().count() <= 60 {
        return line;
    }
    let cut: String = line.chars().take(60).collect();
    let cut = match cut.rfind(' ') {
        Some(i) if i > 30 => cut[..i].to_string(),
        _ => cut,
    };
    format!("{}...", cut.trim_end())
}

fn clean_title(t: &str) -> String {
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() {
        "New chat".into()
    } else {
        t.chars().take(MAX_TITLE).collect()
    }
}

/// Whether a title is really a file path or a model file name (older builds named chats after
/// the model, and llama.cpp reports the model as its full path).
pub fn looks_like_path(t: &str) -> bool {
    let t = t.trim();
    let lower = t.to_lowercase();
    t.contains('\\')
        || (t.contains('/') && !t.contains(' '))
        || MODEL_EXTENSIONS.iter().any(|e| lower.ends_with(e))
}

const MODEL_EXTENSIONS: [&str; 4] = [".gguf", ".safetensors", ".bin", ".ggml"];

/// The last part of a model path or id, without its extension and shard suffix:
/// `C:\models\Qwen3-8B-Q4_K_M.gguf` and `unsloth/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf` both give
/// `Qwen3-8B-Q4_K_M`.
pub fn model_label(id: &str) -> String {
    let trimmed = id.trim().trim_end_matches(['/', '\\']);
    let mut base = trimmed.rsplit(['/', '\\']).next().unwrap_or("");
    // Byte offsets below are checked against char boundaries: a CJK or emoji title with a "/"
    // panicked here on a byte slice, and the panic hid every saved chat.
    for ext in MODEL_EXTENSIONS {
        let cut = base.len().wrapping_sub(ext.len());
        if base.len() > ext.len() && base.is_char_boundary(cut) && base[cut..].eq_ignore_ascii_case(ext) {
            base = &base[..cut];
        }
    }
    // "-00001-of-00003"
    if base.len() > 15 && base.is_char_boundary(base.len() - 15) {
        let tail = &base[base.len() - 15..];
        let t = tail.as_bytes();
        if t[0] == b'-' && &tail[6..10] == "-of-" && t[1..6].iter().chain(&t[10..15]).all(u8::is_ascii_digit) {
            base = &base[..base.len() - 15];
        }
    }
    if base.is_empty() { id.trim().to_string() } else { base.to_string() }
}

/// The title to show for a stored chat: a path-like title becomes the model's short name.
pub fn display_title(t: &str) -> String {
    if looks_like_path(t) {
        let label = model_label(t);
        if label.is_empty() { "New chat".into() } else { clean_title(&label) }
    } else {
        clean_title(t)
    }
}

/// The request that asks a model to name a chat: its first message (and the start of the first
/// reply, when there is one). Thinking is switched off by the caller.
pub fn title_request(first_user: &str, first_reply: &str) -> Vec<crate::chat::ChatMessage> {
    let user: String = first_user.chars().take(1500).collect();
    let reply: String = first_reply.chars().take(600).collect();
    let mut convo = format!("User: {user}");
    if !reply.trim().is_empty() {
        convo.push_str(&format!("\n\nAssistant: {reply}"));
    }
    vec![
        crate::chat::ChatMessage {
            role: "system".into(),
            content: "You name conversations. Reply with a short title of 2 to 6 words for the conversation below. No quotes, no punctuation at the end, no explanation.".into(),
        },
        crate::chat::ChatMessage { role: "user".into(), content: convo.as_str().into() },
    ]
}

/// A model's answer to `title_request`, cleaned: thinking blocks, a "Title:" prefix, quotes,
/// Markdown marks and trailing punctuation removed, first non-empty line only, at most 60
/// characters. `None` when nothing usable is left.
pub fn clean_model_title(raw: &str) -> Option<String> {
    let mut text = raw.to_string();
    while let (Some(a), Some(b)) = (text.find("<think>"), text.find("</think>")) {
        if b < a {
            break;
        }
        text.replace_range(a..b + "</think>".len(), "");
    }
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut t = line.to_string();
    for prefix in ["conversation title:", "chat title:", "title:"] {
        if t.to_lowercase().starts_with(prefix) {
            t = t[prefix.len()..].trim().to_string();
        }
    }
    let quotes = |c: char| matches!(c, '"' | '\'' | '*' | '#' | '`' | '\u{201c}' | '\u{201d}') || c.is_whitespace();
    let t = t.trim_matches(quotes);
    let t = t.trim_end_matches(['.', ':', ';', ',', '!']);
    let t = t.trim_matches(quotes);
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() || looks_like_path(&t) {
        return None;
    }
    Some(title_from(&t))
}

fn write_atomic(path: &Path, text: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let mut f = std::fs::File::create(&tmp)?;
    std::io::Write::write_all(&mut f, text.as_bytes())?;
    // On disk before the rename, so a power cut cannot leave an empty chat file.
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Check a chat before it is stored: a valid id, known roles, attachments within the size limit.
pub fn validate(chat: &Chat) -> Result<()> {
    check_id(&chat.id)?;
    if let Some(f) = &chat.folder_id {
        check_id(f)?;
    }
    validate_settings(&chat.settings)?;
    for m in &chat.messages {
        if m.suggestions.len() > crate::chat_suggest::MAX_SUGGESTIONS || m.suggestions.iter().any(|x| x.chars().count() > crate::chat_suggest::MAX_SUGGESTION_CHARS) {
            return Err(Error::Invalid("too many or too long suggested replies".into()));
        }
        if m.versions.len() > MAX_VERSIONS || m.versions.iter().any(|v| !v.get("content").is_some_and(|c| c.is_string()) || !v.get("created_at").is_some_and(|c| c.is_string())) {
            return Err(Error::Invalid("the other answers to a message are not in a form Anvil knows".into()));
        }
        if m.role != "user" && m.role != "assistant" {
            return Err(Error::Invalid(format!("unknown message role '{}'", m.role)));
        }
        for a in &m.attachments {
            if a.kind != "image" && a.kind != "text" {
                return Err(Error::Invalid(format!("unknown attachment kind '{}'", a.kind)));
            }
            if a.kind == "image" && !a.data.starts_with("data:image/") {
                return Err(Error::Invalid(format!("{} is not an embedded image", a.name)));
            }
            if a.data.len() > MAX_ATTACHMENT_BYTES {
                return Err(Error::Invalid(format!("{} is larger than {} MB", a.name, MAX_ATTACHMENT_BYTES / (1024 * 1024))));
            }
        }
    }
    Ok(())
}

/// Store a chat, stamping `updated_at` (and `created_at` the first time). Returns what was stored.
pub fn save(dir: &Path, mut chat: Chat, now: &str) -> Result<Chat> {
    validate(&chat)?;
    chat.title = clean_title(&chat.title);
    if chat.created_at.is_empty() {
        chat.created_at = now.to_string();
    }
    chat.updated_at = now.to_string();
    write_atomic(&chat_path(dir, &chat.id)?, &serde_json::to_string_pretty(&chat)?)?;
    Ok(chat)
}

pub fn load(dir: &Path, id: &str) -> Result<Chat> {
    let path = chat_path(dir, id)?;
    let text = std::fs::read_to_string(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => Error::Invalid(format!("chat {id} does not exist")),
        _ => e.into(),
    })?;
    serde_json::from_str(&text).map_err(|e| Error::Invalid(format!("{} is not valid: {e}", path.display())))
}

/// Delete a chat. Returns whether there was one.
pub fn delete(dir: &Path, id: &str) -> Result<bool> {
    let path = chat_path(dir, id)?;
    match std::fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

/// Every stored chat, in no particular order. Files that do not parse are skipped (they stay on
/// disk untouched).
pub fn load_all(dir: &Path) -> Vec<Chat> {
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut out = vec![];
    for e in entries.flatten() {
        let p = e.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !name.ends_with(".json") || name.starts_with('_') {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&p) {
            if let Ok(c) = serde_json::from_str::<Chat>(&text) {
                out.push(c);
            }
        }
    }
    out
}

/// Text around the first case-insensitive match of `q` in `text`, or None.
fn snippet(text: &str, q: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let pos = lower.find(q)?;
    // Lowercasing can shift byte offsets in some scripts; map back by characters.
    let char_pos = lower[..pos].chars().count();
    let chars: Vec<char> = text.chars().collect();
    let start = char_pos.saturating_sub(30);
    let end = (char_pos + q.chars().count() + 50).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        s = format!("...{s}");
    }
    if end < chars.len() {
        s.push_str("...");
    }
    Some(s)
}

pub fn summary(c: &Chat, snippet: Option<String>) -> ChatSummary {
    let model = c.messages.iter().rev().find_map(|m| m.model.clone()).or_else(|| c.settings.model.clone());
    ChatSummary {
        id: c.id.clone(),
        title: display_title(&c.title),
        folder_id: c.folder_id.clone(),
        pinned: c.pinned,
        created_at: c.created_at.clone(),
        updated_at: c.updated_at.clone(),
        messages: c.messages.len(),
        model,
        snippet,
    }
}

/// Chats as list entries: pinned first, then most recently updated. With a query, only chats
/// whose title or any message contains it (case-insensitive), with a snippet of the match.
pub fn list(chats: &[Chat], query: Option<&str>) -> Vec<ChatSummary> {
    let q = query.map(|q| q.trim().to_lowercase()).filter(|q| !q.is_empty());
    let mut out: Vec<ChatSummary> = chats
        .iter()
        .filter_map(|c| match &q {
            None => Some(summary(c, None)),
            Some(q) => {
                if c.title.to_lowercase().contains(q.as_str()) {
                    return Some(summary(c, None));
                }
                c.messages.iter().find_map(|m| snippet(&m.content, q)).map(|s| summary(c, Some(s)))
            }
        })
        .collect();
    out.sort_by(|a, b| b.pinned.cmp(&a.pinned).then_with(|| b.updated_at.cmp(&a.updated_at)).then_with(|| a.title.cmp(&b.title)));
    out
}

// ---- Folders and memories ----

pub fn load_library(root: &Path) -> Result<Library> {
    let path = library_path(root);
    match std::fs::read_to_string(&path) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| Error::Invalid(format!("{} is not valid: {e}", path.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Library::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn save_library(root: &Path, lib: &Library) -> Result<()> {
    write_atomic(&library_path(root), &serde_json::to_string_pretty(lib)?)
}

/// Add or replace a folder (by id). An empty id gets a new one.
pub fn upsert_folder(lib: &mut Library, mut folder: Folder, now: &str) -> Result<Folder> {
    if folder.id.is_empty() {
        folder.id = new_id();
    }
    check_id(&folder.id)?;
    validate_settings(&folder.settings)?;
    folder.name = folder.name.split_whitespace().collect::<Vec<_>>().join(" ");
    if folder.name.is_empty() {
        return Err(Error::Invalid("a folder needs a name".into()));
    }
    folder.name = folder.name.chars().take(MAX_TITLE).collect();
    match lib.folders.iter_mut().find(|f| f.id == folder.id) {
        Some(existing) => {
            folder.created_at = existing.created_at.clone();
            *existing = folder.clone();
        }
        None => {
            if lib.folders.len() >= MAX_FOLDERS {
                return Err(Error::Invalid(format!("at most {MAX_FOLDERS} folders")));
            }
            if folder.created_at.is_empty() {
                folder.created_at = now.to_string();
            }
            lib.folders.push(folder.clone());
        }
    }
    Ok(folder)
}

/// Remove a folder. Its chats move out of it (into no folder), and its memories become global
/// but switched off, so nothing the user wrote is lost. Returns the chats that changed.
pub fn delete_folder(lib: &mut Library, chats: &mut [Chat], id: &str) -> Vec<String> {
    lib.folders.retain(|f| f.id != id);
    for m in lib.memories.iter_mut().filter(|m| m.folder_id.as_deref() == Some(id)) {
        m.folder_id = None;
        m.enabled = false;
    }
    let mut changed = vec![];
    for c in chats.iter_mut().filter(|c| c.folder_id.as_deref() == Some(id)) {
        c.folder_id = None;
        changed.push(c.id.clone());
    }
    changed
}

/// Add or replace a memory (by id). An empty id gets a new one.
pub fn upsert_memory(lib: &mut Library, mut memory: Memory, now: &str) -> Result<Memory> {
    if memory.id.is_empty() {
        memory.id = new_id();
    }
    check_id(&memory.id)?;
    memory.text = memory.text.trim().to_string();
    if memory.text.is_empty() {
        return Err(Error::Invalid("a memory needs some text".into()));
    }
    if memory.text.chars().count() > MAX_MEMORY {
        return Err(Error::Invalid(format!("keep a memory under {MAX_MEMORY} characters")));
    }
    if let Some(f) = &memory.folder_id {
        if !lib.folders.iter().any(|x| &x.id == f) {
            return Err(Error::Invalid("that folder does not exist".into()));
        }
    }
    memory.updated_at = now.to_string();
    match lib.memories.iter_mut().find(|m| m.id == memory.id) {
        Some(existing) => {
            memory.created_at = existing.created_at.clone();
            *existing = memory.clone();
        }
        None => {
            if lib.memories.len() >= MAX_MEMORIES {
                return Err(Error::Invalid(format!("at most {MAX_MEMORIES} memories")));
            }
            memory.created_at = now.to_string();
            lib.memories.push(memory.clone());
        }
    }
    Ok(memory)
}

pub fn delete_memory(lib: &mut Library, id: &str) -> bool {
    let before = lib.memories.len();
    lib.memories.retain(|m| m.id != id);
    before != lib.memories.len()
}

// ---- Export and import ----

/// A chat as Markdown: title, folder and model, then each message under a heading.
pub fn to_markdown(chat: &Chat, folder: Option<&str>) -> String {
    let mut s = format!("# {}\n\n", chat.title);
    let mut meta = vec![];
    if let Some(f) = folder {
        meta.push(format!("Folder: {f}"));
    }
    if let Some(m) = chat.messages.iter().rev().find_map(|m| m.model.clone()).or_else(|| chat.settings.model.clone()) {
        meta.push(format!("Model: {m}"));
    }
    if !chat.created_at.is_empty() {
        meta.push(format!("Started: {}", chat.created_at));
    }
    if !meta.is_empty() {
        s.push_str(&format!("{}\n\n", meta.join(" · ")));
    }
    if let Some(p) = chat.settings.system_prompt.as_deref().filter(|p| !p.trim().is_empty()) {
        s.push_str(&format!("## System prompt\n\n{}\n\n", p.trim()));
    }
    for m in &chat.messages {
        let who = if m.role == "user" { "You".to_string() } else { m.model.clone().unwrap_or_else(|| "Assistant".into()) };
        s.push_str(&format!("## {who}\n\n"));
        for a in &m.attachments {
            s.push_str(&format!("_Attached {}: {}_\n\n", a.kind, a.name));
        }
        s.push_str(m.content.trim_end());
        s.push_str("\n\n");
        if let Some(e) = &m.error {
            s.push_str(&format!("_Error: {e}_\n\n"));
        }
    }
    s
}

/// Memories as a Markdown list, global ones first, then by folder.
pub fn memories_markdown(lib: &Library) -> String {
    let mut s = String::from("# Memories\n\n");
    let mut section = |title: &str, items: Vec<&Memory>| {
        if items.is_empty() {
            return;
        }
        s.push_str(&format!("## {title}\n\n"));
        for m in items {
            let off = if m.enabled { "" } else { " (off)" };
            s.push_str(&format!("- {}{off}\n", m.text.replace('\n', "\n  ")));
        }
        s.push('\n');
    };
    section("All chats", lib.memories.iter().filter(|m| m.folder_id.is_none()).collect());
    for f in &lib.folders {
        section(&f.name, lib.memories.iter().filter(|m| m.folder_id.as_deref() == Some(f.id.as_str())).collect());
    }
    s
}

/// A folder on this PC means nothing on another one, and its path can name the user.
fn forget_source_folders(chats: &mut [Chat], folders: &mut [Folder]) {
    chats.iter_mut().for_each(|c| c.settings.source_folder = None);
    folders.iter_mut().for_each(|f| f.settings.source_folder = None);
}

pub fn bundle(mut chats: Vec<Chat>, lib: &Library, now: &str) -> Bundle {
    let mut folders = lib.folders.clone();
    forget_source_folders(&mut chats, &mut folders);
    Bundle { schema: SCHEMA.into(), exported_at: now.into(), chats, folders, memories: lib.memories.clone() }
}

/// An `anvil-chats/1` bundle, or a single chat as exported on its own.
pub fn parse_import(text: &str) -> Result<Bundle> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| Error::Invalid(format!("not a JSON file: {e}")))?;
    if let Some(schema) = v.get("schema").and_then(|s| s.as_str()) {
        if schema != SCHEMA {
            return Err(Error::Invalid(format!("unknown format '{schema}' (expected {SCHEMA})")));
        }
        return serde_json::from_value(v).map_err(|e| Error::Invalid(format!("not a valid chat export: {e}")));
    }
    if v.get("messages").is_some() && v.get("id").is_some() {
        let chat: Chat = serde_json::from_value(v).map_err(|e| Error::Invalid(format!("not a valid chat: {e}")))?;
        return Ok(Bundle { schema: SCHEMA.into(), exported_at: String::new(), chats: vec![chat], folders: vec![], memories: vec![] });
    }
    Err(Error::Invalid(format!("not an Anvil chat export (expected {SCHEMA})")))
}

/// Merge a bundle into the library and the chats folder. Never overwrites: a chat whose id is
/// taken gets a new id, and folders and memories that already exist (same id) are kept as they
/// are. Chats pointing at a folder that does not exist land in no folder.
pub fn import(dir: &Path, lib: &mut Library, mut b: Bundle, now: &str) -> Result<ImportOutcome> {
    forget_source_folders(&mut b.chats, &mut b.folders);
    let mut out = ImportOutcome::default();
    for f in b.folders {
        if !valid_id(&f.id) || lib.folders.iter().any(|x| x.id == f.id) {
            continue;
        }
        upsert_folder(lib, f, now)?;
        out.folders += 1;
    }
    for m in b.memories {
        if !valid_id(&m.id) || lib.memories.iter().any(|x| x.id == m.id) {
            continue;
        }
        let mut m = m;
        if m.folder_id.as_ref().is_some_and(|f| !lib.folders.iter().any(|x| &x.id == f)) {
            m.folder_id = None;
        }
        let created = m.created_at.clone();
        let stored = upsert_memory(lib, m, now)?;
        if !created.is_empty() {
            if let Some(x) = lib.memories.iter_mut().find(|x| x.id == stored.id) {
                x.created_at = created;
            }
        }
        out.memories += 1;
    }
    let taken: HashSet<String> = load_all(dir).into_iter().map(|c| c.id).collect();
    for mut c in b.chats {
        if !valid_id(&c.id) || taken.contains(&c.id) {
            c.id = new_id();
            out.renamed += 1;
        }
        if c.folder_id.as_ref().is_some_and(|f| !lib.folders.iter().any(|x| &x.id == f)) {
            c.folder_id = None;
        }
        // Keep the original dates; fill them only when missing.
        validate(&c)?;
        c.title = clean_title(&c.title);
        for d in [&mut c.created_at, &mut c.updated_at] {
            if d.is_empty() {
                *d = now.to_string();
            }
        }
        write_atomic(&chat_path(dir, &c.id)?, &serde_json::to_string_pretty(&c)?)?;
        out.chats += 1;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-11-30T10:00:00.000Z";
    const LATER: &str = "2026-11-30T11:00:00.000Z";

    fn msg(role: &str, text: &str) -> StoredMessage {
        StoredMessage { id: new_id(), role: role.into(), content: text.into(), reasoning: String::new(), attachments: vec![], model: None, stats: None, error: None, created_at: NOW.into(), tool_calls: vec![], tool_turns: vec![], suggestions: vec![], pace: None, versions: vec![] }
    }

    fn chat(id: &str, title: &str, msgs: Vec<StoredMessage>) -> Chat {
        Chat { id: id.into(), title: title.into(), folder_id: None, pinned: false, created_at: String::new(), updated_at: String::new(), settings: ChatSettings::default(), messages: msgs }
    }

    #[test]
    fn ids_cannot_escape_the_folder() {
        assert!(valid_id("3f2a-11"));
        assert!(!valid_id(""));
        assert!(!valid_id("../settings"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("_library"));
        assert!(!valid_id(&"a".repeat(65)));
        assert!(chat_path(Path::new("x"), "..").is_err());
    }

    #[test]
    fn titles_come_from_the_first_line() {
        assert_eq!(title_from("\n  Explain   KV cache\nmore"), "Explain KV cache");
        assert_eq!(title_from("   "), "New chat");
        let long = "word ".repeat(30);
        let t = title_from(&long);
        assert!(t.ends_with("...") && t.chars().count() <= 63, "{t}");
    }

    #[test]
    fn path_titles_show_as_the_model_name() {
        assert!(looks_like_path(r"C:\models\unsloth\Qwen3-8B-Q4_K_M.gguf"));
        assert!(looks_like_path("lmstudio-community/Qwen3-8B-GGUF"));
        assert!(looks_like_path("qwen3-8b.gguf"));
        assert!(!looks_like_path("Explain KV cache"));
        assert!(!looks_like_path("Compare llama.cpp and vLLM / SGLang"));
        assert_eq!(model_label(r"C:\models\unsloth\Qwen3-8B-Q4_K_M.gguf"), "Qwen3-8B-Q4_K_M");
        assert_eq!(model_label("/home/me/m/GLM-4.6-UD-Q2_K_XL-00001-of-00003.gguf"), "GLM-4.6-UD-Q2_K_XL");
        assert_eq!(model_label("qwen3.6-35b-a3b"), "qwen3.6-35b-a3b");
        assert_eq!(display_title(r"D:\ai\models\gemma-3-27b-it-Q4_K_M.gguf"), "gemma-3-27b-it-Q4_K_M");
        assert_eq!(display_title("  Explain   KV cache "), "Explain KV cache");
        let c = chat("p1", r"C:\models\Qwen3-8B-Q4_K_M.gguf", vec![]);
        assert_eq!(summary(&c, None).title, "Qwen3-8B-Q4_K_M", "the list never shows a path");
        // Multi-byte titles never panic on a byte slice.
        for t in ["量子コンピュータについて/説明してください", "对比/llama.cpp和vLLM的速度表现如何呢", "🚀🚀🚀🚀🚀/🔥🔥🔥🔥🔥🔥", "模型/qwen-量子-00001-of-00003.gguf", "x/日本語.GGUF"] {
            let _ = model_label(t);
            let _ = display_title(t);
        }
        assert_eq!(model_label("x/日本語.GGUF"), "日本語");
    }

    #[test]
    fn model_titles_are_cleaned() {
        assert_eq!(clean_model_title("\"KV Cache Quantization Tips.\"").as_deref(), Some("KV Cache Quantization Tips"));
        assert_eq!(clean_model_title("<think>the user asks about fans</think>\n\nTitle: **GPU fan curve**").as_deref(), Some("GPU fan curve"));
        assert_eq!(clean_model_title("\n\n  Parsing GGUF headers\nBecause the user...").as_deref(), Some("Parsing GGUF headers"));
        assert_eq!(clean_model_title("   "), None);
        assert_eq!(clean_model_title(r"C:\models\x.gguf"), None, "never a path");
        let long = clean_model_title(&"word ".repeat(40)).unwrap();
        assert!(long.chars().count() <= 63);
        let req = title_request("How do I parse GGUF?", "");
        assert_eq!(req.len(), 2);
        assert_eq!(req[0].role, "system");
    }

    #[test]
    fn avatars_validate_and_stay_optional() {
        let lib = Library::default();
        let json = serde_json::to_string(&lib).unwrap();
        assert!(!json.contains("avatars"), "default avatars are not written: {json}");
        let old: Library = serde_json::from_str(r#"{"folders":[],"memories":[]}"#).unwrap();
        assert!(old.avatars.is_default());

        let ok = Avatar { kind: "initials".into(), text: "LA".into(), color: "#2f6690".into(), image: String::new() };
        assert!(validate_avatar(&ok).is_ok());
        assert!(validate_avatar(&Avatar { kind: "emoji".into(), text: "\u{1f916}".into(), ..Default::default() }).is_ok());
        assert!(validate_avatar(&Avatar { kind: "initials".into(), text: " ".into(), ..Default::default() }).is_err());
        assert!(validate_avatar(&Avatar { color: "red".into(), ..ok.clone() }).is_err());
        assert!(validate_avatar(&Avatar { kind: "image".into(), image: r"C:\me.png".into(), ..Default::default() }).is_err(), "never a path");
        assert!(validate_avatar(&Avatar { kind: "image".into(), image: "https://example.com/me.png".into(), ..Default::default() }).is_err(), "never a link");
        assert!(validate_avatar(&Avatar { kind: "image".into(), image: "data:image/png;base64,iVBORw0KGgo=".into(), ..Default::default() }).is_ok());
        assert!(validate_avatar(&Avatar { kind: "image".into(), image: format!("data:image/png;base64,{}", "A".repeat(MAX_AVATAR_BYTES)), ..Default::default() }).is_err());
        assert!(validate_avatar(&Avatar { kind: "hologram".into(), ..Default::default() }).is_err());

        // A chat with its own avatar is checked when stored.
        let mut c = chat("av", "x", vec![]);
        c.settings.avatars = Some(Avatars { user: Avatar::default(), assistant: Avatar { kind: "image".into(), image: "file:///x.png".into(), ..Default::default() } });
        assert!(validate(&c).is_err());
    }

    #[test]
    fn chats_survive_a_restart() {
        // What the app does: save on every message, then a new process lists and loads from disk.
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(DIR);
        let mut c = chat("restart-1", "Explain KV cache", vec![msg("user", "Explain KV cache")]);
        c = save(&dir, c, NOW).unwrap();
        c.messages.push(msg("assistant", "It stores keys and values."));
        let stored = save(&dir, c, LATER).unwrap();
        // Nothing is cached in memory: a fresh read sees both messages and both dates.
        let listed = list(&load_all(&dir), None);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].messages, 2);
        let back = load(&dir, "restart-1").unwrap();
        assert_eq!(back, stored);
        assert_eq!(back.created_at, NOW);
        assert_eq!(back.updated_at, LATER);
        assert!(!dir.join("restart-1.json.tmp").exists(), "the atomic write leaves no temp file");
    }

    #[test]
    fn save_load_list_delete() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(DIR);
        let a = save(&dir, chat("a1", "First", vec![msg("user", "Hello"), msg("assistant", "Hi there, about GGUF files")]), NOW).unwrap();
        assert_eq!(a.created_at, NOW);
        let mut b = chat("b2", "  Second   chat ", vec![msg("user", "Other")]);
        b.pinned = false;
        let b = save(&dir, b, LATER).unwrap();
        assert_eq!(b.title, "Second chat");
        assert_eq!(load(&dir, "a1").unwrap(), a);

        let all = load_all(&dir);
        let l = list(&all, None);
        assert_eq!(l.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["b2", "a1"], "newest first");
        assert_eq!(l[1].messages, 2);

        // Pinned goes first even when older.
        let mut a2 = a.clone();
        a2.pinned = true;
        let a2 = save(&dir, a2, NOW).unwrap();
        assert_eq!(a2.created_at, NOW, "created_at kept");
        let l = list(&load_all(&dir), None);
        assert_eq!(l[0].id, "a1");

        // Search finds titles and message text, with a snippet.
        let l = list(&load_all(&dir), Some("gguf"));
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].snippet.as_deref(), Some("Hi there, about GGUF files"));
        assert_eq!(list(&load_all(&dir), Some("SECOND"))[0].id, "b2");
        assert!(list(&load_all(&dir), Some("nothing like this")).is_empty());

        assert!(delete(&dir, "a1").unwrap());
        assert!(!delete(&dir, "a1").unwrap());
        assert!(load(&dir, "a1").is_err());
    }

    #[test]
    fn broken_files_and_the_library_are_not_chats() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(DIR);
        save(&dir, chat("ok", "Fine", vec![]), NOW).unwrap();
        std::fs::write(dir.join("broken.json"), "{ not json").unwrap();
        save_library(d.path(), &Library::default()).unwrap();
        let all = load_all(&dir);
        assert_eq!(all.len(), 1);
        assert!(dir.join("broken.json").exists(), "left untouched");
    }

    #[test]
    fn validation_refuses_bad_messages_and_attachments() {
        let mut c = chat("v", "x", vec![msg("system", "no")]);
        assert!(validate(&c).is_err());
        c.messages = vec![msg("user", "look")];
        c.messages[0].attachments.push(Attachment { kind: "image".into(), name: "a.png".into(), mime: "image/png".into(), data: "https://example.com/a.png".into(), from_folder: false });
        assert!(validate(&c).is_err(), "images must be embedded, never fetched");
        c.messages[0].attachments[0].data = "data:image/png;base64,iVBORw0KGgo=".into();
        assert!(validate(&c).is_ok());
        c.messages[0].attachments[0].data = format!("data:image/png;base64,{}", "A".repeat(MAX_ATTACHMENT_BYTES));
        assert!(validate(&c).is_err());
    }

    #[test]
    fn folders_and_memories() {
        let mut lib = Library::default();
        let f = upsert_folder(&mut lib, Folder { id: String::new(), name: "  Work  ".into(), settings: ChatSettings { system_prompt: Some("Be brief.".into()), ..Default::default() }, created_at: String::new() }, NOW).unwrap();
        assert_eq!(f.name, "Work");
        assert!(valid_id(&f.id));
        assert!(upsert_folder(&mut lib, Folder { id: String::new(), name: " ".into(), settings: Default::default(), created_at: String::new() }, NOW).is_err());
        // Rename keeps created_at.
        let renamed = upsert_folder(&mut lib, Folder { name: "Job".into(), created_at: String::new(), ..f.clone() }, LATER).unwrap();
        assert_eq!(renamed.created_at, NOW);
        assert_eq!(lib.folders.len(), 1);

        let g = upsert_memory(&mut lib, Memory { id: String::new(), text: " I use Windows 11. ".into(), folder_id: None, enabled: true, created_at: String::new(), updated_at: String::new() }, NOW).unwrap();
        assert_eq!(g.text, "I use Windows 11.");
        let m = upsert_memory(&mut lib, Memory { id: String::new(), text: "Answer in Spanish.".into(), folder_id: Some(f.id.clone()), enabled: true, created_at: String::new(), updated_at: String::new() }, NOW).unwrap();
        assert!(upsert_memory(&mut lib, Memory { id: String::new(), text: "x".into(), folder_id: Some("nope".into()), enabled: true, created_at: String::new(), updated_at: String::new() }, NOW).is_err());
        assert!(upsert_memory(&mut lib, Memory { id: String::new(), text: "  ".into(), folder_id: None, enabled: true, created_at: String::new(), updated_at: String::new() }, NOW).is_err());
        let edited = upsert_memory(&mut lib, Memory { text: "I use Windows 11 Pro.".into(), ..g.clone() }, LATER).unwrap();
        assert_eq!((edited.created_at.as_str(), edited.updated_at.as_str()), (NOW, LATER));

        let md = memories_markdown(&lib);
        assert!(md.contains("## All chats\n\n- I use Windows 11 Pro."));
        assert!(md.contains("## Job\n\n- Answer in Spanish."));

        // Deleting the folder frees its chats and keeps its memories, switched off.
        let mut chats = vec![chat("c1", "in", vec![]), chat("c2", "out", vec![])];
        chats[0].folder_id = Some(f.id.clone());
        let changed = delete_folder(&mut lib, &mut chats, &f.id);
        assert_eq!(changed, ["c1"]);
        assert!(chats[0].folder_id.is_none());
        let kept = lib.memories.iter().find(|x| x.id == m.id).unwrap();
        assert!(kept.folder_id.is_none() && !kept.enabled);

        assert!(delete_memory(&mut lib, &m.id));
        assert!(!delete_memory(&mut lib, &m.id));

        let d = tempfile::tempdir().unwrap();
        save_library(d.path(), &lib).unwrap();
        assert_eq!(load_library(d.path()).unwrap(), lib);
        std::fs::write(library_path(d.path()), "nope").unwrap();
        assert!(load_library(d.path()).is_err(), "a broken library is an error, never silently emptied");
    }

    #[test]
    fn markdown_export() {
        let mut c = chat("m", "KV cache", vec![msg("user", "What is it?"), msg("assistant", "Keys and values.\n")]);
        c.messages[1].model = Some("qwen3.6".into());
        c.messages[0].attachments.push(Attachment { kind: "text".into(), name: "notes.txt".into(), mime: "text/plain".into(), data: "x".into(), from_folder: false });
        c.settings.system_prompt = Some("Be brief.".into());
        let md = to_markdown(&c, Some("Work"));
        assert!(md.starts_with("# KV cache\n\nFolder: Work · Model: qwen3.6\n\n## System prompt\n\nBe brief.\n\n## You\n\n_Attached text: notes.txt_\n\nWhat is it?\n\n## qwen3.6\n\nKeys and values.\n"), "{md}");
    }

    #[test]
    fn a_folder_on_this_pc_is_not_exported_or_imported() {
        let t = tempfile::tempdir().unwrap();
        let mut c = chat("a1", "Shop", vec![msg("user", "hi")]);
        c.settings.source_folder = Some("/home/ana/shop".into());
        assert_eq!(save(t.path(), c.clone(), NOW).unwrap().settings.source_folder.as_deref(), Some("/home/ana/shop"));
        let text = serde_json::to_string(&bundle(vec![c.clone()], &Library::default(), NOW)).unwrap();
        assert!(!text.contains("/home/ana"));
        let other = tempfile::tempdir().unwrap();
        import(other.path(), &mut Library::default(), parse_import(&serde_json::to_string(&c).unwrap()).unwrap(), NOW).unwrap();
        assert_eq!(load(other.path(), "a1").unwrap().settings.source_folder, None);
    }

    #[test]
    fn import_never_overwrites() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(DIR);
        let mut lib = Library::default();
        let f = upsert_folder(&mut lib, Folder { id: "f1".into(), name: "Work".into(), settings: Default::default(), created_at: String::new() }, NOW).unwrap();
        save(&dir, chat("c1", "Mine", vec![msg("user", "keep me")]), NOW).unwrap();

        let mut incoming = chat("c1", "Theirs", vec![msg("user", "imported")]);
        incoming.folder_id = Some("f2".into());
        incoming.updated_at = "2026-01-01T00:00:00.000Z".into();
        let mut orphan = chat("c3", "Orphan", vec![]);
        orphan.folder_id = Some("gone".into());
        let b = Bundle {
            schema: SCHEMA.into(),
            exported_at: NOW.into(),
            chats: vec![incoming, orphan],
            folders: vec![f.clone(), Folder { id: "f2".into(), name: "Home".into(), settings: Default::default(), created_at: NOW.into() }],
            memories: vec![Memory { id: "m1".into(), text: "Short answers".into(), folder_id: Some("gone".into()), enabled: true, created_at: "2026-01-01T00:00:00.000Z".into(), updated_at: String::new() }],
        };
        let text = serde_json::to_string(&b).unwrap();
        let out = import(&dir, &mut lib, parse_import(&text).unwrap(), LATER).unwrap();
        assert_eq!(out, ImportOutcome { chats: 2, folders: 1, memories: 1, renamed: 1 });
        assert_eq!(load(&dir, "c1").unwrap().title, "Mine");
        let all = load_all(&dir);
        let theirs = all.iter().find(|c| c.title == "Theirs").unwrap();
        assert_ne!(theirs.id, "c1");
        assert_eq!(theirs.folder_id.as_deref(), Some("f2"));
        assert_eq!(theirs.updated_at, "2026-01-01T00:00:00.000Z", "dates survive");
        assert!(all.iter().find(|c| c.id == "c3").unwrap().folder_id.is_none());
        assert_eq!(lib.memories[0].folder_id, None);
        assert_eq!(lib.memories[0].created_at, "2026-01-01T00:00:00.000Z");

        // A single exported chat imports too; other JSON does not.
        let one = serde_json::to_string(&chat("solo", "Solo", vec![])).unwrap();
        assert_eq!(parse_import(&one).unwrap().chats.len(), 1);
        assert!(parse_import(r#"{"schema":"anvil-bundle/1"}"#).is_err());
        assert!(parse_import(r#"{"hello":1}"#).is_err());
        assert!(parse_import("not json").is_err());
    }
}

#[cfg(test)]
mod tool_fields_tests {
    use super::*;

    #[test]
    fn tool_settings_and_calls_round_trip_and_stay_optional() {
        let old: StoredMessage = serde_json::from_str(r#"{"id":"a","role":"assistant","content":"hi"}"#).unwrap();
        assert!(old.tool_calls.is_empty());
        assert!(!serde_json::to_string(&old).unwrap().contains("tool_calls"), "chats without tools are stored as before");
        let s: ChatSettings = serde_json::from_str(r#"{"tools":{"enabled":true,"servers":["fetch"],"skill":"research-topic"}}"#).unwrap();
        let t = s.tools.clone().unwrap();
        assert!(t.enabled);
        assert_eq!(t.servers, vec!["fetch"]);
        assert_eq!(serde_json::from_str::<ChatSettings>(&serde_json::to_string(&s).unwrap()).unwrap(), s);
        assert!(!serde_json::to_string(&ChatSettings::default()).unwrap().contains("tools"));
    }
}

#[cfg(test)]
mod pace_and_suggestion_fields_tests {
    use super::*;

    #[test]
    fn new_fields_round_trip_and_stay_optional() {
        let old: StoredMessage = serde_json::from_str(r#"{"id":"a","role":"assistant","content":"hi"}"#).unwrap();
        assert!(old.suggestions.is_empty() && old.pace.is_none());
        let json = serde_json::to_string(&old).unwrap();
        assert!(!json.contains("suggestions") && !json.contains("pace"), "old chats are stored as before: {json}");
        let s: ChatSettings = serde_json::from_str(r#"{"pace":8,"suggestions":true,"suggest_send":false,"top_p":0.9,"context_hint":16384,"preset":"story"}"#).unwrap();
        assert_eq!((s.pace, s.suggestions, s.top_p, s.context_hint, s.preset.as_deref()), (Some(8.0), Some(true), Some(0.9), Some(16384), Some("story")));
        assert_eq!(serde_json::from_str::<ChatSettings>(&serde_json::to_string(&s).unwrap()).unwrap(), s);
        assert!(!serde_json::to_string(&ChatSettings::default()).unwrap().contains("pace"));
    }

    #[test]
    fn settings_and_suggestions_are_checked_when_stored() {
        let base = || Chat { id: "s1".into(), title: "x".into(), folder_id: None, pinned: false, created_at: String::new(), updated_at: String::new(), settings: ChatSettings::default(), messages: vec![] };
        let mut c = base();
        c.settings.pace = Some(8.0);
        assert!(validate(&c).is_ok());
        c.settings.pace = Some(-2.0);
        assert!(validate(&c).is_err());
        c = base();
        c.settings.top_p = Some(2.0);
        assert!(validate(&c).is_err());
        c = base();
        c.settings.preset = Some("../x".into());
        assert!(validate(&c).is_err());
        c = base();
        let mut m: StoredMessage = serde_json::from_str(r#"{"id":"a","role":"assistant","content":"hi"}"#).unwrap();
        m.suggestions = vec!["one".into(); crate::chat_suggest::MAX_SUGGESTIONS];
        c.messages.push(m.clone());
        assert!(validate(&c).is_ok());
        m.suggestions = vec!["one".into(); crate::chat_suggest::MAX_SUGGESTIONS + 1];
        c.messages = vec![m.clone()];
        assert!(validate(&c).is_err());
        m.suggestions = vec![];
        m.versions = vec![serde_json::json!({"content": "hello", "created_at": "", "model": "b"}); MAX_VERSIONS];
        c.messages = vec![m.clone()];
        assert!(validate(&c).is_ok());
        assert_eq!(serde_json::from_str::<Chat>(&serde_json::to_string(&c).unwrap()).unwrap(), c);
        m.versions.push(m.versions[0].clone());
        c.messages = vec![m.clone()];
        assert!(validate(&c).is_err());
        m.versions = vec![serde_json::json!({"text": 1})];
        c.messages = vec![m];
        assert!(validate(&c).is_err());
        let mut lib = Library::default();
        assert!(upsert_folder(&mut lib, Folder { id: String::new(), name: "Hot".into(), settings: ChatSettings { temperature: Some(9.0), ..Default::default() }, created_at: String::new() }, "now").is_err());
    }
}

#[cfg(test)]
mod delivery_and_suggest_options_tests {
    use super::*;

    #[test]
    fn delivery_and_suggest_options_round_trip_and_validate() {
        let s: ChatSettings = serde_json::from_str(r#"{"delivery":{"mode":"whole","delay":"fixed","seconds":4},"suggest_options":{"count":6,"style":"in_character"}}"#).unwrap();
        let d = s.delivery.clone().unwrap();
        assert_eq!((d.mode.as_str(), d.delay.as_str(), d.seconds, d.chars_per_second, d.split), ("whole", "fixed", 4.0, 30.0, false), "missing fields take the defaults");
        let o = s.suggest_options.clone().unwrap();
        assert_eq!((o.count, o.length.as_str(), o.style.as_str()), (6, "short", "in_character"));
        assert!(validate_settings(&s).is_ok());
        assert_eq!(serde_json::from_str::<ChatSettings>(&serde_json::to_string(&s).unwrap()).unwrap(), s);
        assert!(!serde_json::to_string(&ChatSettings::default()).unwrap().contains("delivery"), "old chats are stored as before");

        let bad_d = |f: fn(&mut Delivery)| {
            let mut d = Delivery { mode: "whole".into(), ..Default::default() };
            f(&mut d);
            validate_settings(&ChatSettings { delivery: Some(d), ..Default::default() }).is_err()
        };
        assert!(bad_d(|d| d.mode = "later".into()));
        assert!(bad_d(|d| d.delay = "random".into()));
        assert!(bad_d(|d| d.seconds = -1.0));
        assert!(bad_d(|d| d.max_seconds = f64::NAN));
        assert!(bad_d(|d| d.min_seconds = 20.0));
        assert!(bad_d(|d| d.chars_per_second = 0.0));
        assert!(!bad_d(|d| d.split = true));

        let bad_o = |f: fn(&mut SuggestOptions)| {
            let mut o = SuggestOptions::default();
            f(&mut o);
            validate_settings(&ChatSettings { suggest_options: Some(o), ..Default::default() }).is_err()
        };
        assert!(bad_o(|o| o.count = 1));
        assert!(bad_o(|o| o.count = 9));
        assert!(!bad_o(|o| o.count = 8));
        assert!(bad_o(|o| o.length = "epic".into()));
        assert!(bad_o(|o| o.style = "rude".into()));
        assert!(bad_o(|o| o.instruction = "x".repeat(MAX_SUGGEST_INSTRUCTION + 1)));
    }
}
