//! The prompt builder's saved state: the user's own dropdown options (goals, tools, constraints)
//! and the prompts they kept, in `<Anvil home>/prompts.json`.
//!
//! The prompts themselves are rendered by the UI (`src/lib/prompts.ts`). Before anything is
//! stored, `sanitize` takes out what must never leave the machine in a prompt pasted into a
//! hosted model: the user folder (replaced with `~`), the install id, and API keys or tokens.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const FILE_NAME: &str = "prompts.json";
/// Custom options per category.
pub const MAX_OPTIONS: usize = 50;
pub const MAX_OPTION_LEN: usize = 160;
/// Saved prompts kept (newest first).
pub const MAX_SAVED: usize = 100;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PromptLibrary {
    /// Category id (`goal`, `tools`, `constraints`, ...) to the user's own options, in the order added.
    #[serde(default)]
    pub options: BTreeMap<String, Vec<String>>,
    /// Kept prompts, newest first.
    #[serde(default)]
    pub saved: Vec<SavedPrompt>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SavedPrompt {
    pub id: String,
    pub name: String,
    /// Template id it was built from.
    pub template: String,
    pub created_at: String,
    pub markdown: String,
}

pub fn path(root: &Path) -> PathBuf {
    root.join(FILE_NAME)
}

/// The library at `path`; a missing file is an empty library. A file that does not parse is an
/// error, so a later save never overwrites it with nothing.
pub fn load(path: &Path) -> Result<PromptLibrary> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| Error::Invalid(format!("{} is not valid: {e}", path.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PromptLibrary::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn save(path: &Path, lib: &PromptLibrary) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(lib)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn valid_category(c: &str) -> bool {
    !c.is_empty() && c.len() <= 40 && c.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '_' || ch == '-')
}

/// Add one option to a category. Trims it, refuses empty, overlong and unknown-shaped categories,
/// and ignores a duplicate (case-insensitive). Returns whether it was added.
pub fn add_option(lib: &mut PromptLibrary, category: &str, value: &str) -> Result<bool> {
    if !valid_category(category) {
        return Err(Error::Invalid(format!("unknown option list '{category}'")));
    }
    let v = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if v.is_empty() {
        return Err(Error::Invalid("an option needs some text".into()));
    }
    if v.chars().count() > MAX_OPTION_LEN {
        return Err(Error::Invalid(format!("keep an option under {MAX_OPTION_LEN} characters")));
    }
    let list = lib.options.entry(category.to_string()).or_default();
    if list.iter().any(|o| o.eq_ignore_ascii_case(&v)) {
        return Ok(false);
    }
    if list.len() >= MAX_OPTIONS {
        return Err(Error::Invalid(format!("at most {MAX_OPTIONS} options per list; remove one first")));
    }
    list.push(v);
    Ok(true)
}

/// Remove an option (case-insensitive). Returns whether one was removed; an emptied category goes.
pub fn remove_option(lib: &mut PromptLibrary, category: &str, value: &str) -> bool {
    let Some(list) = lib.options.get_mut(category) else { return false };
    let before = list.len();
    list.retain(|o| !o.eq_ignore_ascii_case(value.trim()));
    let removed = list.len() != before;
    if list.is_empty() {
        lib.options.remove(category);
    }
    removed
}

/// Keep a prompt (sanitized), newest first, at most `MAX_SAVED`.
pub fn add_saved(lib: &mut PromptLibrary, name: &str, template: &str, markdown: &str, now: &str, home: Option<&Path>, secrets: &[&str]) -> SavedPrompt {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = if name.is_empty() { template.to_string() } else { name.chars().take(120).collect() };
    let p = SavedPrompt {
        id: uuid::Uuid::new_v4().to_string(),
        name: sanitize(&name, home, secrets),
        template: template.to_string(),
        created_at: now.to_string(),
        markdown: sanitize(markdown, home, secrets),
    };
    lib.saved.insert(0, p.clone());
    lib.saved.truncate(MAX_SAVED);
    p
}

pub fn delete_saved(lib: &mut PromptLibrary, id: &str) -> bool {
    let before = lib.saved.len();
    lib.saved.retain(|p| p.id != id);
    before != lib.saved.len()
}

/// Replace every case-insensitive occurrence of `needle` in `text`.
fn replace_ci(text: &str, needle: &str, with: &str) -> String {
    if needle.is_empty() {
        return text.to_string();
    }
    let lower = text.to_lowercase();
    let n = needle.to_lowercase();
    // Lowercasing can change byte lengths for some scripts; fall back to exact matching then.
    if lower.len() != text.len() {
        return text.replace(needle, with);
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(pos) = lower[i..].find(&n) {
        out.push_str(&text[i..i + pos]);
        out.push_str(with);
        i += pos + n.len();
    }
    out.push_str(&text[i..]);
    out
}

/// Token prefixes that mark a secret (OpenAI, Anthropic, Hugging Face, GitHub, Slack, AWS).
const KEY_PREFIXES: &[&str] = &["sk-", "hf_", "ghp_", "gho_", "github_pat_", "xoxb-", "xoxp-", "AKIA"];

fn redact_keys(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        let is_key = KEY_PREFIXES.iter().any(|p| word.starts_with(p) && word.len() >= p.len() + 16);
        out.push_str(if is_key { "[redacted key]" } else { word });
        word.clear();
    };
    let mut after_bearer = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            word.push(ch);
        } else {
            if after_bearer && word.len() >= 12 {
                out.push_str("[redacted token]");
                word.clear();
                after_bearer = false;
            } else {
                after_bearer = word.eq_ignore_ascii_case("bearer") && ch == ' ';
                flush(&mut word, &mut out);
            }
            out.push(ch);
        }
    }
    if after_bearer && word.len() >= 12 {
        out.push_str("[redacted token]");
    } else {
        flush(&mut word, &mut out);
    }
    out
}

/// Replace `<drive>:\Users\<name>`, `/Users/<name>` and `/home/<name>` folders that are not the
/// current user's (`home` covers that one) with `~`: both slash styles, JSON-escaped
/// backslashes, any case. `Public` and `Shared` stay.
fn generic_homes(text: &str) -> String {
    let mut out = text.to_string();
    for marker in [":\\\\users\\\\", ":\\users\\", ":/users/", "/users/", "/home/"] {
        // ASCII lowercasing keeps byte offsets, so positions found in `lower` index `out`.
        let lower = out.to_ascii_lowercase();
        let mut result = String::with_capacity(out.len());
        let mut i = 0;
        while let Some(found) = lower[i..].find(marker) {
            let pos = i + found;
            let drive = marker.starts_with(':');
            let start = if drive && pos > 0 && out.as_bytes()[pos - 1].is_ascii_alphabetic() { pos - 1 } else { pos };
            let after = pos + marker.len();
            let name_len = out[after..]
                .find(|c: char| c == '/' || c == '\\' || c.is_whitespace() || c == '"' || c == '\'' || c == '`')
                .unwrap_or(out.len() - after);
            let name = &out[after..after + name_len];
            // A bare `/users/` right after a drive colon is a drive path kept on purpose.
            let after_colon = !drive && pos > 0 && out.as_bytes()[pos - 1] == b':';
            if name_len == 0 || name.eq_ignore_ascii_case("public") || name.eq_ignore_ascii_case("shared") || after_colon {
                result.push_str(&out[i..after]);
                i = after;
                continue;
            }
            result.push_str(&out[i..start]);
            result.push('~');
            i = after + name_len;
        }
        result.push_str(&out[i..]);
        out = result;
    }
    out
}

/// Take out what must not be pasted into a hosted model: the user folder becomes `~` (both slash
/// styles, any case), each of `secrets` (the install id) becomes `[redacted]`, and API keys or
/// bearer tokens become `[redacted key]` / `[redacted token]`.
pub fn sanitize(text: &str, home: Option<&Path>, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    for s in secrets.iter().map(|s| s.trim()).filter(|s| s.len() >= 6) {
        out = replace_ci(&out, s, "[redacted]");
    }
    if let Some(h) = home {
        let h = h.to_string_lossy().trim_end_matches(['/', '\\']).to_string();
        if h.len() > 3 {
            let fwd = h.replace('\\', "/");
            let back = h.replace('/', "\\");
            out = replace_ci(&out, &back, "~");
            out = replace_ci(&out, &fwd, "~");
        }
    }
    out = generic_homes(&out);
    redact_keys(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_trimmed_deduped_and_capped() {
        let mut lib = PromptLibrary::default();
        assert!(add_option(&mut lib, "goal", "  run   4 coding agents ").unwrap());
        assert!(!add_option(&mut lib, "goal", "Run 4 coding agents").unwrap());
        assert_eq!(lib.options["goal"], vec!["run 4 coding agents"]);
        assert!(add_option(&mut lib, "goal", "   ").is_err());
        assert!(add_option(&mut lib, "Bad Category", "x").is_err());
        assert!(add_option(&mut lib, "tools", &"x".repeat(MAX_OPTION_LEN + 1)).is_err());
        for i in 0..MAX_OPTIONS - 1 {
            add_option(&mut lib, "goal", &format!("g{i}")).unwrap();
        }
        assert!(add_option(&mut lib, "goal", "one too many").is_err());
        assert!(remove_option(&mut lib, "goal", "RUN 4 CODING AGENTS"));
        assert!(!remove_option(&mut lib, "goal", "missing"));
        assert!(remove_option(&mut lib, "tools", "x") == false);
    }

    #[test]
    fn removing_the_last_option_drops_the_category() {
        let mut lib = PromptLibrary::default();
        add_option(&mut lib, "constraints", "no cloud").unwrap();
        assert!(remove_option(&mut lib, "constraints", "no cloud"));
        assert!(!lib.options.contains_key("constraints"));
    }

    #[test]
    fn load_and_save_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let p = path(dir.path());
        assert_eq!(load(&p).unwrap(), PromptLibrary::default());
        let mut lib = PromptLibrary::default();
        add_option(&mut lib, "tools", "Claude Code").unwrap();
        add_saved(&mut lib, "Slow agents", "troubleshoot-speed", "# Help", "2026-11-30T10:00:00Z", None, &[]);
        save(&p, &lib).unwrap();
        assert_eq!(load(&p).unwrap(), lib);
        std::fs::write(&p, "not json").unwrap();
        assert!(load(&p).is_err());
    }

    #[test]
    fn saved_prompts_are_sanitized_newest_first_and_capped() {
        let mut lib = PromptLibrary::default();
        let home = Path::new("C:\\Users\\Lucia");
        let md = "Model at C:\\Users\\lucia\\Anvil\\models\\q.gguf and c:/users/LUCIA/x, id 3f2a9c1e-77aa-4c1b-9d2e-0a1b2c3d4e5f";
        let p = add_saved(&mut lib, "  ", "review-config", md, "t", Some(home), &["3f2a9c1e-77aa-4c1b-9d2e-0a1b2c3d4e5f"]);
        assert_eq!(p.name, "review-config");
        assert_eq!(p.markdown, "Model at ~\\Anvil\\models\\q.gguf and ~/x, id [redacted]");
        for i in 0..MAX_SAVED + 5 {
            add_saved(&mut lib, &format!("n{i}"), "t", "m", "t", None, &[]);
        }
        assert_eq!(lib.saved.len(), MAX_SAVED);
        assert_eq!(lib.saved[0].name, format!("n{}", MAX_SAVED + 4));
        let id = lib.saved[0].id.clone();
        assert!(delete_saved(&mut lib, &id));
        assert!(!delete_saved(&mut lib, &id));
    }

    #[test]
    fn sanitize_catches_other_homes_keys_and_tokens() {
        let t = "D:\\Users\\bob\\m.gguf /home/alice/models /Users/carol/x C:/Users/Public/y d:/users/eve/z E:\\\\Users\\\\fay\\\\w \
                 key sk-abcdefghijklmnopqrstuvwx hf_ABCDEFGHIJKLMNOPQRSTUV Authorization: Bearer abcdef1234567890xyz ok";
        let s = sanitize(t, None, &[]);
        assert_eq!(
            s,
            "~\\m.gguf ~/models ~/x C:/Users/Public/y ~/z ~\\\\w key [redacted key] [redacted key] Authorization: Bearer [redacted token] ok"
        );
        // Short words and ordinary prefixes stay.
        assert_eq!(sanitize("task-runner sk-1 hf_x", None, &[]), "task-runner sk-1 hf_x");
        // Short secrets are ignored rather than redacting common text.
        assert_eq!(sanitize("abc", None, &["abc"]), "abc");
    }
}
