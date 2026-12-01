//! Chat presets ("setups") for the Chat page: a named bundle of system prompt, sampling,
//! thinking, a context hint, reading pace, suggested replies and tools on or off, applied to a
//! chat when it is created or from its settings.
//!
//! Built-in presets live in code and are read-only; the user can hide them and restore them
//! (like the built-in default profiles). The user's own presets, the hidden built-ins and the
//! app defaults for Chat are stored in `<home>/chats/_presets.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::chats::{self, valid_id, Delivery, SuggestOptions, MAX_PACE, MAX_SYSTEM_PROMPT};
use crate::{Error, Result};

pub const FILE: &str = "_presets.json";
pub const MAX_PRESETS: usize = 100;
pub const MAX_NAME: usize = 60;
pub const MAX_DESCRIPTION: usize = 200;

/// What a preset sets on a chat. `None` leaves the chat's own value (or what it inherits).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct PresetSettings {
    pub system_prompt: Option<String>,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    /// "off", "on" or "default".
    pub thinking: Option<String>,
    pub max_tokens: Option<u32>,
    pub context_hint: Option<u32>,
    /// Reading pace in tokens per second; 0 is off.
    pub pace: Option<f64>,
    pub suggestions: Option<bool>,
    /// How many suggested replies, how long and in what style.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggest_options: Option<SuggestOptions>,
    /// Streamed, or the whole reply after a delay.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<Delivery>,
    /// Tools on or off (which servers stay as the chat has them).
    pub tools: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub description: String,
    pub settings: PresetSettings,
    /// Set by Anvil for built-ins; ignored when saving.
    pub builtin: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// App-wide defaults for Chat, used where a chat and its folder set nothing.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct ChatDefaults {
    /// Reading pace in tokens per second; `None` or 0 is off.
    pub pace: Option<f64>,
    /// Suggested replies on for chats that do not say.
    pub suggestions: bool,
    /// Clicking a suggestion sends it instead of putting it in the message box.
    pub suggest_send: bool,
    /// Preset a new chat starts from (`None`: none).
    pub new_chat_preset: Option<String>,
    /// Suggested replies for chats that do not say (`None`: 3 varied short ones).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggest_options: Option<SuggestOptions>,
    /// Delivery for chats that do not say (`None`: streamed).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery: Option<Delivery>,
}

/// What is stored in `chats/_presets.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct PresetFile {
    pub custom: Vec<Preset>,
    pub hidden: Vec<String>,
    pub defaults: ChatDefaults,
}

/// What the Chat page gets: presets to offer (built-ins not hidden, then the user's), the hidden
/// built-ins (to restore) and the app defaults.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct PresetView {
    pub presets: Vec<Preset>,
    pub hidden: Vec<Preset>,
    pub defaults: ChatDefaults,
}

fn builtin(id: &str, name: &str, description: &str, settings: PresetSettings) -> Preset {
    Preset { id: id.into(), name: name.into(), description: description.into(), settings, builtin: true, created_at: String::new(), updated_at: String::new() }
}

/// The built-in presets, in the order they are offered.
pub fn builtins() -> Vec<Preset> {
    let s = |x: PresetSettings| x;
    vec![
        builtin("quick", "Quick chat", "Short, direct answers as fast as the model writes them.", s(PresetSettings {
            system_prompt: Some("Answer briefly and directly. Use a short list or a small table when it helps.".into()),
            temperature: Some(0.7),
            thinking: Some("off".into()),
            max_tokens: Some(1024),
            pace: Some(0.0),
            suggestions: Some(false),
            tools: Some(false),
            ..Default::default()
        })),
        builtin("thoughtful", "Thoughtful", "Thinking on and room for a long answer, for questions that need reasoning.", s(PresetSettings {
            system_prompt: Some("Think the problem through before answering. State assumptions, then give a clear answer.".into()),
            temperature: Some(0.6),
            top_p: Some(0.95),
            thinking: Some("on".into()),
            max_tokens: Some(8192),
            context_hint: Some(32768),
            pace: Some(0.0),
            suggestions: Some(false),
            ..Default::default()
        })),
        builtin("story", "Roleplay and story", "Creative replies that arrive whole after a typing delay, paragraph by paragraph, with in-character replies to pick from.", s(PresetSettings {
            system_prompt: Some("You are a creative storyteller and roleplay partner. Stay in character, write vivid but compact scenes of one to three paragraphs, and end each turn where the user can act.".into()),
            temperature: Some(1.0),
            top_p: Some(0.95),
            thinking: Some("off".into()),
            max_tokens: Some(1024),
            context_hint: Some(16384),
            pace: Some(8.0),
            suggestions: Some(true),
            suggest_options: Some(SuggestOptions { count: 4, length: "mixed".into(), style: "in_character".into(), instruction: String::new() }),
            delivery: Some(Delivery { mode: "whole".into(), delay: "typing".into(), seconds: 3.0, chars_per_second: 40.0, min_seconds: 1.5, max_seconds: 10.0, split: true }),
            tools: Some(false),
        })),
        builtin("coding", "Coding helper", "Precise, low temperature, code first, with room for longer files.", s(PresetSettings {
            system_prompt: Some("You are a senior software engineer. Answer with working code first, then a short explanation. Name files and functions, and point out edge cases.".into()),
            temperature: Some(0.2),
            top_p: Some(0.9),
            thinking: Some("off".into()),
            max_tokens: Some(8192),
            context_hint: Some(32768),
            pace: Some(0.0),
            suggestions: Some(false),
            ..Default::default()
        })),
        builtin("study", "Study buddy", "Explains step by step and checks understanding, with follow-up questions to pick.", s(PresetSettings {
            system_prompt: Some("You are a patient tutor. Explain step by step with a simple example, then ask one short question to check understanding.".into()),
            temperature: Some(0.5),
            thinking: Some("off".into()),
            max_tokens: Some(2048),
            pace: Some(15.0),
            suggestions: Some(true),
            tools: Some(false),
            ..Default::default()
        })),
        builtin("brainstorm", "Brainstorm", "High variety, many ideas, and suggested directions to explore next.", s(PresetSettings {
            system_prompt: Some("Brainstorm freely. Give many varied ideas as a list, from safe to bold, one line each, then name the two most promising.".into()),
            temperature: Some(1.1),
            top_p: Some(0.95),
            thinking: Some("off".into()),
            max_tokens: Some(2048),
            pace: Some(0.0),
            suggestions: Some(true),
            tools: Some(false),
            ..Default::default()
        })),
    ]
}

pub fn is_builtin(id: &str) -> bool {
    builtins().iter().any(|p| p.id == id)
}

pub fn path(root: &Path) -> PathBuf {
    chats::dir(root).join(FILE)
}

/// The stored file; a missing file is the empty default, a broken one an error (never emptied).
pub fn load(root: &Path) -> Result<PresetFile> {
    let p = path(root);
    match std::fs::read_to_string(&p) {
        Ok(t) => serde_json::from_str(&t).map_err(|e| Error::Invalid(format!("{} is not valid: {e}", p.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PresetFile::default()),
        Err(e) => Err(e.into()),
    }
}

pub fn save(root: &Path, f: &PresetFile) -> Result<()> {
    let p = path(root);
    std::fs::create_dir_all(p.parent().expect("chats dir"))?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(f)?)?;
    std::fs::rename(&tmp, &p)?;
    Ok(())
}

pub fn view(f: &PresetFile) -> PresetView {
    let all = builtins();
    let (hidden, shown): (Vec<Preset>, Vec<Preset>) = all.into_iter().partition(|p| f.hidden.contains(&p.id));
    let mut presets = shown;
    presets.extend(f.custom.iter().cloned().map(|mut p| {
        p.builtin = false;
        p
    }));
    PresetView { presets, hidden, defaults: f.defaults.clone() }
}

fn check_pace(p: Option<f64>) -> Result<()> {
    if let Some(p) = p {
        if !p.is_finite() || !(0.0..=MAX_PACE).contains(&p) {
            return Err(Error::Invalid(format!("the reading pace must be between 0 (off) and {MAX_PACE} tokens per second")));
        }
    }
    Ok(())
}

/// Check what a preset sets, with the same ranges as a chat's settings.
pub fn validate_settings(s: &PresetSettings) -> Result<()> {
    let as_chat = chats::ChatSettings {
        system_prompt: s.system_prompt.clone(),
        temperature: s.temperature,
        top_p: s.top_p,
        thinking: s.thinking.clone(),
        max_tokens: s.max_tokens,
        context_hint: s.context_hint,
        pace: s.pace,
        delivery: s.delivery.clone(),
        suggest_options: s.suggest_options.clone(),
        ..Default::default()
    };
    chats::validate_settings(&as_chat)?;
    if s.max_tokens == Some(0) {
        return Err(Error::Invalid("max tokens must be at least 1".into()));
    }
    Ok(())
}

pub fn validate_defaults(d: &ChatDefaults) -> Result<()> {
    check_pace(d.pace)?;
    if let Some(x) = &d.delivery {
        chats::validate_delivery(x)?;
    }
    if let Some(o) = &d.suggest_options {
        chats::validate_suggest_options(o)?;
    }
    if let Some(id) = &d.new_chat_preset {
        if !valid_id(id) {
            return Err(Error::Invalid(format!("'{id}' is not a valid preset id")));
        }
    }
    Ok(())
}

/// Add or replace one of the user's presets (by id; an empty id gets a new one). Built-ins are
/// read-only: saving one under its id is refused, save a copy instead.
pub fn upsert(f: &mut PresetFile, mut p: Preset, now: &str) -> Result<Preset> {
    if p.id.is_empty() {
        p.id = chats::new_id();
    }
    if !valid_id(&p.id) {
        return Err(Error::Invalid(format!("'{}' is not a valid preset id", p.id)));
    }
    if is_builtin(&p.id) {
        return Err(Error::Invalid("built-in presets cannot be changed; save a copy under a new name".into()));
    }
    p.name = p.name.split_whitespace().collect::<Vec<_>>().join(" ");
    if p.name.is_empty() {
        return Err(Error::Invalid("a preset needs a name".into()));
    }
    if p.name.chars().count() > MAX_NAME {
        return Err(Error::Invalid(format!("keep the name under {MAX_NAME} characters")));
    }
    p.description = p.description.trim().chars().take(MAX_DESCRIPTION).collect();
    if let Some(sp) = &p.settings.system_prompt {
        if sp.chars().count() > MAX_SYSTEM_PROMPT {
            return Err(Error::Invalid(format!("keep the system prompt under {MAX_SYSTEM_PROMPT} characters")));
        }
    }
    validate_settings(&p.settings)?;
    p.builtin = false;
    p.updated_at = now.to_string();
    match f.custom.iter_mut().find(|x| x.id == p.id) {
        Some(existing) => {
            p.created_at = existing.created_at.clone();
            *existing = p.clone();
        }
        None => {
            if f.custom.len() >= MAX_PRESETS {
                return Err(Error::Invalid(format!("at most {MAX_PRESETS} presets")));
            }
            p.created_at = now.to_string();
            f.custom.push(p.clone());
        }
    }
    Ok(p)
}

/// Delete one of the user's presets, or hide a built-in (it can be restored). Returns whether
/// anything changed. A preset that new chats started from stops being the default.
pub fn delete(f: &mut PresetFile, id: &str) -> Result<bool> {
    let changed = if is_builtin(id) {
        if f.hidden.iter().any(|h| h == id) {
            false
        } else {
            f.hidden.push(id.to_string());
            true
        }
    } else {
        let before = f.custom.len();
        f.custom.retain(|p| p.id != id);
        before != f.custom.len()
    };
    if changed && f.defaults.new_chat_preset.as_deref() == Some(id) {
        f.defaults.new_chat_preset = None;
    }
    Ok(changed)
}

/// Show every hidden built-in again. Returns the ids restored.
pub fn restore(f: &mut PresetFile) -> Vec<String> {
    std::mem::take(&mut f.hidden).into_iter().filter(|id| is_builtin(id)).collect()
}

pub fn set_defaults(f: &mut PresetFile, d: ChatDefaults) -> Result<()> {
    validate_defaults(&d)?;
    f.defaults = d;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-12-01T10:00:00.000Z";
    const LATER: &str = "2026-12-01T11:00:00.000Z";

    fn custom(name: &str) -> Preset {
        Preset { name: name.into(), settings: PresetSettings { temperature: Some(0.4), pace: Some(12.0), suggestions: Some(true), ..Default::default() }, ..Default::default() }
    }

    #[test]
    fn builtins_are_valid_and_unique() {
        let all = builtins();
        assert!(all.len() >= 6);
        let mut ids: Vec<&str> = all.iter().map(|p| p.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len());
        for p in &all {
            assert!(valid_id(&p.id) && p.builtin, "{}", p.id);
            validate_settings(&p.settings).unwrap();
            assert!(p.name.chars().count() <= MAX_NAME && !p.description.is_empty());
        }
        let story = all.iter().find(|p| p.id == "story").unwrap();
        assert_eq!((story.settings.suggestions, story.settings.pace), (Some(true), Some(8.0)));
        let d = story.settings.delivery.as_ref().expect("the story preset delivers whole messages");
        assert_eq!((d.mode.as_str(), d.split), ("whole", true));
        assert_eq!(story.settings.suggest_options.as_ref().map(|o| o.style.as_str()), Some("in_character"));
        assert_eq!(all.iter().find(|p| p.id == "thoughtful").unwrap().settings.thinking.as_deref(), Some("on"));
    }

    #[test]
    fn crud_and_validation() {
        let mut f = PresetFile::default();
        let p = upsert(&mut f, custom("  My   setup "), NOW).unwrap();
        assert_eq!(p.name, "My setup");
        assert!(valid_id(&p.id) && !p.builtin);
        assert_eq!(view(&f).presets.last().unwrap().id, p.id, "custom presets come after the built-ins");

        let edited = upsert(&mut f, Preset { name: "Renamed".into(), created_at: String::new(), ..p.clone() }, LATER).unwrap();
        assert_eq!((edited.created_at.as_str(), edited.updated_at.as_str()), (NOW, LATER));
        assert_eq!(f.custom.len(), 1);

        assert!(upsert(&mut f, custom(" "), NOW).is_err(), "a name is needed");
        assert!(upsert(&mut f, custom(&"n".repeat(MAX_NAME + 1)), NOW).is_err());
        assert!(upsert(&mut f, Preset { id: "quick".into(), ..custom("Mine") }, NOW).is_err(), "built-ins are read-only");
        assert!(upsert(&mut f, Preset { id: "../x".into(), ..custom("Bad id") }, NOW).is_err());
        let bad = |s: PresetSettings| upsert(&mut PresetFile::default(), Preset { settings: s, ..custom("x") }, NOW).is_err();
        assert!(bad(PresetSettings { temperature: Some(3.0), ..Default::default() }));
        assert!(bad(PresetSettings { top_p: Some(1.5), ..Default::default() }));
        assert!(bad(PresetSettings { pace: Some(-1.0), ..Default::default() }));
        assert!(bad(PresetSettings { pace: Some(f64::NAN), ..Default::default() }));
        assert!(bad(PresetSettings { pace: Some(MAX_PACE + 1.0), ..Default::default() }));
        assert!(bad(PresetSettings { thinking: Some("maybe".into()), ..Default::default() }));
        assert!(bad(PresetSettings { max_tokens: Some(0), ..Default::default() }));
        assert!(bad(PresetSettings { delivery: Some(Delivery { min_seconds: 9.0, max_seconds: 2.0, ..Default::default() }), ..Default::default() }));
        assert!(bad(PresetSettings { suggest_options: Some(SuggestOptions { count: 0, ..Default::default() }), ..Default::default() }));
        assert!(bad(PresetSettings { system_prompt: Some("x".repeat(MAX_SYSTEM_PROMPT + 1)), ..Default::default() }));

        assert!(delete(&mut f, &p.id).unwrap());
        assert!(!delete(&mut f, &p.id).unwrap());
        assert!(f.custom.is_empty());
    }

    #[test]
    fn builtins_hide_and_restore() {
        let mut f = PresetFile::default();
        f.defaults.new_chat_preset = Some("story".into());
        assert!(delete(&mut f, "story").unwrap());
        assert!(!delete(&mut f, "story").unwrap(), "hiding twice changes nothing");
        assert_eq!(f.defaults.new_chat_preset, None, "a hidden preset is no longer the default");
        let v = view(&f);
        assert!(!v.presets.iter().any(|p| p.id == "story"));
        assert_eq!(v.hidden.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["story"]);
        f.hidden.push("not-a-builtin".into());
        assert_eq!(restore(&mut f), ["story"]);
        assert!(f.hidden.is_empty());
        assert_eq!(view(&f).presets.len(), builtins().len());
    }

    #[test]
    fn defaults_validate() {
        let mut f = PresetFile::default();
        set_defaults(&mut f, ChatDefaults { pace: Some(8.0), suggestions: true, suggest_send: false, new_chat_preset: Some("quick".into()), ..Default::default() }).unwrap();
        assert!(set_defaults(&mut f, ChatDefaults { suggest_options: Some(SuggestOptions { count: 12, ..Default::default() }), ..Default::default() }).is_err());
        assert!(set_defaults(&mut f, ChatDefaults { delivery: Some(Delivery { mode: "soon".into(), ..Default::default() }), ..Default::default() }).is_err());
        assert!(set_defaults(&mut f, ChatDefaults { pace: Some(500.0), ..Default::default() }).is_err());
        assert!(set_defaults(&mut f, ChatDefaults { new_chat_preset: Some("a/b".into()), ..Default::default() }).is_err());
        assert_eq!(f.defaults.pace, Some(8.0));
    }

    /// Keeps the browser preview's and the tests' copy (`src/test/chat-presets-fixture.json`) in
    /// step with the built-ins. Regenerate with
    /// `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core chat_presets`.
    #[test]
    fn preview_fixture_is_current() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/test/chat-presets-fixture.json");
        let want = serde_json::to_string_pretty(&view(&PresetFile::default())).unwrap() + &String::from('\u{a}');
        if std::env::var_os("ANVIL_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &want).unwrap();
        }
        let have = std::fs::read_to_string(&path).unwrap_or_default().replace('\u{d}', "");
        assert!(have == want, "src/test/chat-presets-fixture.json is stale: run ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core chat_presets");
    }

    #[test]
    fn stored_under_the_chats_folder() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(load(d.path()).unwrap(), PresetFile::default(), "missing file is empty");
        let mut f = PresetFile::default();
        upsert(&mut f, custom("Saved"), NOW).unwrap();
        delete(&mut f, "brainstorm").unwrap();
        save(d.path(), &f).unwrap();
        assert!(d.path().join("chats").join("_presets.json").exists());
        assert_eq!(load(d.path()).unwrap(), f);
        // The presets file is not a chat.
        assert!(chats::load_all(&chats::dir(d.path())).is_empty());
        std::fs::write(path(d.path()), "nope").unwrap();
        assert!(load(d.path()).is_err(), "a broken file is an error, never silently emptied");
        // Old files without the newer fields still load.
        std::fs::write(path(d.path()), r#"{"custom":[{"id":"a1","name":"Old"}]}"#).unwrap();
        assert_eq!(load(d.path()).unwrap().custom[0].name, "Old");
    }
}
