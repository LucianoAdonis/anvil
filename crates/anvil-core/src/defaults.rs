//! Built-in default profiles: read-only templates shown on the Profiles page from the first run.
//!
//! Each family (Max quality, Agents in parallel x4, Coding agent, Fast chat, Long documents,
//! Batch JSON extraction, Low memory) has one template per engine where it makes sense. The values
//! come from the presets (`presets.rs`) and the optimizer's rules (`optimize.rs`), with the
//! measured facts of the author's PC (RTX 5090, `local-llm-benchmarks` 2026-11-28 and
//! `docs/RESULTS-exia.md` 2026-11-30). Every measured reason says so the same way: "Measured on
//! the author's RTX 5090 PC, <date>, n=<count>" ("measured here" is for the user's own runs):
//!
//! - thinking off made a 20-page extraction job 4.2 times faster at similar accuracy (n=1 job
//!   each way);
//! - LM Studio wrote 1.7 times more in total with 4 slots (n=2 rounds of 4 requests) and held
//!   JSON schemas 3 of 3 times;
//! - Strata 0.2.21 gained nothing from parallel slots and held 0 of 3 schemas, but wrote short
//!   answers up to 35% faster than LM Studio (n=3 runs per engine);
//! - llama-server with 4 slots served four agents at 74.8 tok/s against 50.4 for one (n=8 turns
//!   per agent);
//! - 16K context lost the longest documents in a real job; 32K did not (n=1 job).
//!
//! A template has no model (`MODEL_PLACEHOLDER`): the user picks one when applying or
//! duplicating it. Applying saves an ordinary profile named after the template id; that profile
//! is the template's "copy". Hiding a template is how it is deleted; `plan_restore` brings back
//! the hidden ones and resets copies whose settings were changed (the model is kept).
//!
//! Pure except `restore`, `set_hidden` and `apply`, which go through the `Store`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::optimize::{Evidence, Goal};
use crate::profiles::{GpuLayers, Profile, Thinking};
use crate::store::Store;
use crate::{Error, Result};

/// Stands in for the model in a template's command preview until one is picked.
pub const MODEL_PLACEHOLDER: &str = "<model>";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NotFor {
    pub engine: EngineKind,
    pub reason: String,
}

/// One kind of setup, shown as a group of templates.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DefaultFamily {
    /// `max-quality`, `agents-x4`, `coding-agent`, `fast-chat`, `long-documents`, `batch-json`,
    /// `low-memory`.
    pub id: String,
    pub title: String,
    pub summary: String,
    /// The optimizer goal that matches, for "Open in Optimize".
    pub goal: Goal,
    /// Agents or requests at once for the optimizer, when the goal takes a count.
    pub agents: Option<u32>,
    /// Engines without a template in this family, and why.
    pub not_for: Vec<NotFor>,
}

/// A read-only template. `profile.name` is `id`; `profile.model` is `MODEL_PLACEHOLDER`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DefaultProfile {
    /// `<engine>-<family>`, e.g. `lmstudio-agents-x4`. Also the name of the profile it creates.
    pub id: String,
    pub family: String,
    pub title: String,
    pub engine: EngineKind,
    /// The trade-off in one line.
    pub tradeoff: String,
    /// Why these values, as sentences, saying what was measured.
    pub why: Vec<String>,
    /// The strongest evidence behind the template (`measured` when a key value was measured).
    pub evidence: Evidence,
    pub profile: Profile,
}

/// Where a template stands against the user's profiles.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DefaultStatus {
    pub id: String,
    pub hidden: bool,
    /// The user's profile created from it (same name), when there is one.
    pub copy: Option<String>,
    /// That profile's settings no longer match the template (the model does not count).
    pub changed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RestoreOutcome {
    /// Templates shown again.
    pub unhidden: Vec<String>,
    /// Profiles reset to their template's settings, keeping their model.
    pub reset: Vec<String>,
}

const THINKING_OFF: &str = "Thinking off: a 20-page extraction job ran 4.2 times faster with it off, at similar accuracy. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way.";
const THINKING_ON: &str = "Thinking on lets the model reason before it answers; it costs time on every reply: a 20-page extraction job took 4.2 times as long with it on. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way.";
const UNMEASURED: &str = "Not measured on the author's PC: a sensible start, not a tuned value.";

pub fn families() -> Vec<DefaultFamily> {
    use EngineKind::*;
    let nf = |engine: EngineKind, reason: &str| NotFor { engine, reason: reason.into() };
    let fam = |id: &str, title: &str, summary: &str, goal: Goal, agents: Option<u32>, not_for: Vec<NotFor>| DefaultFamily {
        id: id.into(),
        title: title.into(),
        summary: summary.into(),
        goal,
        agents,
        not_for,
    };
    vec![
        fam("max-quality", "Max quality", "Thinking on, full-precision cache, one request at a time: for hard questions where speed matters less.", Goal::Chat, None, vec![]),
        fam(
            "agents-x4",
            "Agents in parallel x4",
            "Four slots on one model, so four subagents or requests run at once.",
            Goal::Subagents,
            Some(4),
            vec![nf(Strata, "Strata 0.2.21 gained nothing from parallel slots and 4 slots made single requests slower. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests.")],
        ),
        fam("coding-agent", "Coding agent", "One agent (Claude Code, OpenCode, Cline) with room for its long system prompt.", Goal::CodingAgent, None, vec![]),
        fam("fast-chat", "Fast chat", "Short answers soon: thinking off, a modest context, one slot.", Goal::Chat, None, vec![]),
        fam("long-documents", "Long documents", "128K in one slot, for one long document or a large codebase.", Goal::LongDocuments, None, vec![]),
        fam(
            "batch-json",
            "Batch JSON extraction",
            "Many JSON jobs with a schema, temperature 0.",
            Goal::Extraction,
            Some(4),
            vec![nf(Ollama, "Not measured with Ollama; LM Studio and llama.cpp enforce JSON schemas by grammar.")],
        ),
        fam(
            "low-memory",
            "Low memory",
            "8K context and a smaller cache, for a small GPU or a model that barely fits.",
            Goal::Chat,
            None,
            vec![nf(Strata, "Strata sets its memory use in its own run config.")],
        ),
    ]
}

struct T {
    engine: EngineKind,
    family: &'static str,
    context: u64,
    parallel: u32,
    thinking: Thinking,
    kv: Option<&'static str>,
    fa: Option<bool>,
    temp: Option<f64>,
    port: Option<u16>,
    env: &'static [(&'static str, &'static str)],
    evidence: Evidence,
    tradeoff: &'static str,
    why: &'static [&'static str],
}

#[allow(clippy::too_many_arguments)]
fn t(
    engine: EngineKind,
    family: &'static str,
    context: u64,
    parallel: u32,
    thinking: Thinking,
    kv: Option<&'static str>,
    fa: Option<bool>,
    temp: Option<f64>,
    port: Option<u16>,
    env: &'static [(&'static str, &'static str)],
    evidence: Evidence,
    tradeoff: &'static str,
    why: &'static [&'static str],
) -> T {
    T { engine, family, context, parallel, thinking, kv, fa, temp, port, env, evidence, tradeoff, why }
}

fn table() -> Vec<T> {
    use EngineKind::*;
    use Evidence::*;
    use Thinking::{Off, On};
    const NO_ENV: &[(&str, &str)] = &[];
    vec![
        // Max quality.
        t(LmStudio, "max-quality", 32_768, 1, On, None, None, None, None, NO_ENV, Measured,
          "Best answers on hard questions, but slower: thinking off ran an extraction job 4.2 times faster.",
          &[THINKING_ON, "LM Studio keeps an f16 cache unless its load settings say otherwise."]),
        t(LlamaCpp, "max-quality", 32_768, 1, On, Some("f16"), Some(true), None, Some(8080), NO_ENV, Measured,
          "Best answers on hard questions, but slower: thinking off ran an extraction job 4.2 times faster.",
          &[THINKING_ON, "An f16 cache: no precision traded for memory.", "Flash attention saves memory at long context and is usually as fast or faster."]),
        t(Ollama, "max-quality", 32_768, 1, On, None, None, None, None, &[("OLLAMA_CONTEXT_LENGTH", "32768")], Measured,
          "Best answers on hard questions, but slower: thinking off ran an extraction job 4.2 times faster.",
          &[THINKING_ON, "OLLAMA_CONTEXT_LENGTH raises Ollama's small default context."]),
        t(Strata, "max-quality", 32_768, 1, On, None, None, None, Some(8080), NO_ENV, Measured,
          "Best answers on hard questions, but slower: thinking off ran an extraction job 4.2 times faster.",
          &[THINKING_ON, "Strata's run config sets the cache.", UNMEASURED]),
        // Agents in parallel x4.
        t(LmStudio, "agents-x4", 32_768, 4, Off, None, None, None, None, NO_ENV, Measured,
          "1.7 times more output in total, but each turn is slower and the context is split four ways (32K each).",
          &["LM Studio wrote 1.7 times more in total with four requests at once. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests.", "32K per agent; below about 16K the multi-agent test starts timing out.", THINKING_OFF]),
        t(LlamaCpp, "agents-x4", 32_768, 4, Off, Some("q8_0"), Some(true), None, Some(8080), NO_ENV, Measured,
          "Four agents at 74.8 tok/s in total against 50.4 for one, but each turn is slower; q8_0 halves the 128K cache.",
          &["llama-server with 4 slots served four agents at 74.8 tok/s in total against 50.4 for one; eight agents on four slots queued. Measured on the author's RTX 5090 PC, 2026-11-30, n=8 turns per agent.", "4 x 32K = 128K of context in total, hence the q8_0 cache.", THINKING_OFF]),
        t(Ollama, "agents-x4", 32_768, 4, Off, None, None, None, None, &[("OLLAMA_NUM_PARALLEL", "4"), ("OLLAMA_CONTEXT_LENGTH", "32768")], RuleOfThumb,
          "More output in total, but each turn is slower; Ollama multiplies the context by the slots.",
          &["OLLAMA_NUM_PARALLEL=4 serves four requests at once; llama.cpp-based servers gained 1.5 to 1.7 times at four (LM Studio and llama-server; Measured on the author's RTX 5090 PC, 2026-11-28 and 2026-11-30, n=2 rounds and 8 turns per agent).", UNMEASURED]),
        // Coding agent.
        t(LmStudio, "coding-agent", 65_536, 1, Off, None, None, None, None, NO_ENV, Measured,
          "Room for Claude Code's long prompt; one slot, so a second agent waits.",
          &["64K fits Claude Code's large system prompt; LM Studio's guide asks for more than 25K.", "Claude Code cannot switch thinking per request: turn it off in the model's settings in LM Studio too.", THINKING_OFF]),
        t(LlamaCpp, "coding-agent", 65_536, 1, Off, Some("q8_0"), Some(true), None, Some(8080), NO_ENV, RuleOfThumb,
          "Room for Claude Code's long prompt at half the cache memory; one slot, so a second agent waits.",
          &["q8_0 halves the cache memory of 64K with little quality loss.", "For Qwen models add a tolerant chat template (Integrations).", UNMEASURED]),
        t(Ollama, "coding-agent", 65_536, 1, Off, None, None, None, None, &[("OLLAMA_CONTEXT_LENGTH", "65536")], RuleOfThumb,
          "Room for Claude Code's long prompt; Ollama's default context is much smaller.",
          &["Ollama's guide asks for 64K or more for Claude Code.", UNMEASURED]),
        t(Strata, "coding-agent", 32_768, 1, Off, None, None, None, Some(8080), NO_ENV, Measured,
          "The setup Strata's own connect command was tested with; one slot, so a second agent waits.",
          &["32K with one slot is what `strata connect claude-code` was tested with.", "Strata 0.2.21 did not gain from parallel slots. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests."]),
        // Fast chat.
        t(LmStudio, "fast-chat", 16_384, 1, Off, None, None, Some(0.7), None, NO_ENV, Measured,
          "Answers start soon; very long conversations get cut at 16K.",
          &[THINKING_OFF, "16K keeps a normal conversation without spending memory on context nobody uses."]),
        t(LlamaCpp, "fast-chat", 16_384, 1, Off, None, Some(true), Some(0.7), Some(8080), NO_ENV, Measured,
          "Answers start soon; very long conversations get cut at 16K.",
          &[THINKING_OFF, UNMEASURED]),
        t(Ollama, "fast-chat", 16_384, 1, Off, None, None, Some(0.7), None, &[("OLLAMA_CONTEXT_LENGTH", "16384")], Measured,
          "Answers start soon; very long conversations get cut at 16K.",
          &[THINKING_OFF, UNMEASURED]),
        t(Strata, "fast-chat", 32_768, 1, Off, None, None, Some(0.7), Some(8080), NO_ENV, Measured,
          "Short answers up to 35% faster than LM Studio; one request at a time.",
          &["Strata, drafting with MTP, wrote short answers up to 35% faster than LM Studio on the same file with thinking off; the gap was gone at 16K prompts. Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs per engine.", "The context comes from Strata's run config."]),
        // Long documents.
        t(LmStudio, "long-documents", 131_072, 1, Off, None, None, Some(0.3), None, NO_ENV, Measured,
          "Reads 128K at once, but the cache is large and a 100K prompt takes over ten seconds to read.",
          &["LM Studio read prompts at 7.2K tok/s at 4K and 8.2K at 16K. Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs per prompt size.", "Check the fit first: the cache grows with every token of context."]),
        t(LlamaCpp, "long-documents", 131_072, 1, Off, Some("q8_0"), Some(true), Some(0.3), Some(8080), NO_ENV, RuleOfThumb,
          "Reads 128K at once at half the cache memory; the first word waits for the whole prompt.",
          &["q8_0 halves the 128K cache with a quality loss that is hard to measure.", UNMEASURED]),
        t(Ollama, "long-documents", 131_072, 1, Off, None, None, Some(0.3), None, &[("OLLAMA_CONTEXT_LENGTH", "131072")], RuleOfThumb,
          "Reads 128K at once, but the cache is large; the first word waits for the whole prompt.",
          &[UNMEASURED]),
        t(Strata, "long-documents", 131_072, 1, Off, None, None, Some(0.3), Some(8080), NO_ENV, Measured,
          "Reads long prompts fast (9.2K tok/s at 16K), but needs a Strata run config made for 128K.",
          &["Strata read prompts at 9.2K tok/s at 16K. Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs.", "Pick a 128K run config (for example a `-128k` preset)."]),
        // Batch JSON extraction.
        t(LmStudio, "batch-json", 32_768, 4, Off, None, None, Some(0.0), None, NO_ENV, Measured,
          "A 20-page job fell from 13.5 to 8.2 minutes with 4 slots; each single answer is slower.",
          &["4 slots: LM Studio wrote 1.7 times more in total, and a 20-page job fell from 13.5 to 8.2 minutes. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests and 1 job.", "LM Studio enforces JSON schemas by grammar: 3 of 3 answers held the schema on the first try. Measured on the author's RTX 5090 PC, 2026-11-28, n=3.", "32K per request: 16K lost the longest documents. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job of 20 pages.", THINKING_OFF]),
        t(LlamaCpp, "batch-json", 32_768, 4, Off, Some("q8_0"), Some(true), Some(0.0), Some(8080), NO_ENV, RuleOfThumb,
          "More jobs per minute with 4 slots and schemas enforced by grammar; each single answer is slower.",
          &["llama-server turns a JSON schema into a grammar, as LM Studio does.", "4 x 32K = 128K in total, hence the q8_0 cache.", THINKING_OFF]),
        t(Strata, "batch-json", 32_768, 1, Off, None, None, Some(0.0), Some(8080), NO_ENV, Measured,
          "One job at a time and no schema enforcement: validate every answer and retry.",
          &["Four requests at once were queued, not sped up. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests.", "Strata 0.2.21 does not enforce JSON schemas: 0 of 3 answers held the schema on the first try. Measured on the author's RTX 5090 PC, 2026-11-28, n=3."]),
        // Low memory.
        t(LmStudio, "low-memory", 8_192, 1, Off, None, None, None, None, NO_ENV, RuleOfThumb,
          "The smallest footprint; long conversations and documents get cut at 8K.",
          &["8K of context keeps the cache small.", "For a q8_0 cache set K and V Cache Quantization in LM Studio's load settings (it needs Flash Attention)."]),
        t(LlamaCpp, "low-memory", 8_192, 1, Off, Some("q8_0"), Some(true), None, Some(8080), NO_ENV, RuleOfThumb,
          "The smallest footprint; long conversations and documents get cut at 8K.",
          &["8K of context and a q8_0 cache: about a quarter of the cache memory of 16K at f16.", "If the weights still do not fit, lower GPU layers in the editor."]),
        t(Ollama, "low-memory", 8_192, 1, Off, None, None, None, None, &[("OLLAMA_CONTEXT_LENGTH", "8192"), ("OLLAMA_KV_CACHE_TYPE", "q8_0"), ("OLLAMA_FLASH_ATTENTION", "1")], RuleOfThumb,
          "The smallest footprint; long conversations and documents get cut at 8K.",
          &["OLLAMA_KV_CACHE_TYPE=q8_0 halves the cache; it needs OLLAMA_FLASH_ATTENTION=1."]),
    ]
}

fn slug<T: Serialize>(v: T) -> String {
    serde_json::to_value(v).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()
}

pub fn defaults() -> Vec<DefaultProfile> {
    let fams = families();
    table()
        .into_iter()
        .map(|t| {
            let id = format!("{}-{}", slug(t.engine), t.family);
            let fam_title = fams.iter().find(|f| f.id == t.family).map(|f| f.title.clone()).unwrap_or_default();
            DefaultProfile {
                id: id.clone(),
                family: t.family.to_string(),
                title: format!("{fam_title} ({})", t.engine.display_name()),
                engine: t.engine,
                tradeoff: t.tradeoff.to_string(),
                why: t.why.iter().map(|w| w.to_string()).collect(),
                evidence: t.evidence,
                // Context and slots are what a template is about, so they stay explicit; GPU
                // layers are Auto, so llama.cpp's --fit can still move layers to the CPU when a
                // long context does not fit next to the whole model.
                profile: Profile {
                    name: id,
                    engine: t.engine,
                    model: MODEL_PLACEHOLDER.into(),
                    context: Some(t.context),
                    parallel: Some(t.parallel),
                    gpu_layers: GpuLayers::Auto,
                    kv_cache: t.kv.map(String::from),
                    flash_attention: t.fa,
                    thinking: t.thinking,
                    port: t.port,
                    temperature: t.temp,
                    extra: BTreeMap::new(),
                    args: vec![],
                    env: t.env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
                    ..Profile::default()
                },
            }
        })
        .collect()
}

pub fn find(id: &str) -> Option<DefaultProfile> {
    defaults().into_iter().find(|d| d.id == id)
}

/// The template as the user's own profile: `model` filled in, `name` defaulting to the id.
/// Returns `Error::Invalid` with the validation problems when the result would not be valid.
pub fn to_profile(d: &DefaultProfile, model: &str, name: Option<&str>) -> Result<Profile> {
    let mut p = d.profile.clone();
    p.name = name.map(str::trim).filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| d.id.clone());
    p.model = model.trim().to_string();
    if p.model == MODEL_PLACEHOLDER {
        p.model.clear();
    }
    let problems = p.validate();
    if problems.is_empty() {
        Ok(p)
    } else {
        Err(Error::Invalid(problems.join("; ")))
    }
}

/// Same settings as the template, ignoring the name and the model.
/// Templates set `gpu_layers = "max"` before 0.5.1 and Auto since; a copy made before still
/// counts as unchanged.
pub fn same_settings(template: &Profile, p: &Profile) -> bool {
    let mut a = template.clone();
    a.name = p.name.clone();
    a.model = p.model.clone();
    if a.gpu_layers == GpuLayers::Auto && p.gpu_layers == GpuLayers::Max {
        a.gpu_layers = GpuLayers::Max;
    }
    a == *p
}

pub fn status(defaults: &[DefaultProfile], profiles: &[Profile], hidden: &[String]) -> Vec<DefaultStatus> {
    defaults
        .iter()
        .map(|d| {
            let copy = profiles.iter().find(|p| p.name == d.id);
            DefaultStatus {
                id: d.id.clone(),
                hidden: hidden.contains(&d.id),
                copy: copy.map(|p| p.name.clone()),
                changed: copy.is_some_and(|p| !same_settings(&d.profile, p)),
            }
        })
        .collect()
}

/// What "Restore defaults" does: the hidden templates to show again, and the copies to reset to
/// their template (keeping their model). Hidden ids that are not templates any more are dropped too.
pub fn plan_restore(defaults: &[DefaultProfile], profiles: &[Profile], hidden: &[String]) -> (Vec<String>, Vec<Profile>) {
    let unhide = hidden.to_vec();
    let reset = defaults
        .iter()
        .filter_map(|d| {
            let p = profiles.iter().find(|p| p.name == d.id)?;
            if same_settings(&d.profile, p) {
                return None;
            }
            let mut r = d.profile.clone();
            r.model = p.model.clone();
            Some(r)
        })
        .collect();
    (unhide, reset)
}

pub fn set_hidden(store: &Store, id: &str, hidden: bool) -> Result<()> {
    if find(id).is_none() {
        return Err(Error::Invalid(format!("unknown default profile '{id}'")));
    }
    let mut s = store.settings()?;
    s.hidden_defaults.retain(|h| h != id);
    if hidden {
        s.hidden_defaults.push(id.to_string());
    }
    store.save_settings(&s)
}

pub fn restore(store: &Store) -> Result<RestoreOutcome> {
    let all = defaults();
    let mut s = store.settings()?;
    let (unhidden, reset) = plan_restore(&all, &store.profiles()?, &s.hidden_defaults);
    let mut out = RestoreOutcome { unhidden, reset: vec![] };
    for p in &reset {
        store.save_profile(p)?;
        out.reset.push(p.name.clone());
    }
    s.hidden_defaults.clear();
    store.save_settings(&s)?;
    Ok(out)
}

/// Save a template as the user's profile (replacing one of the same name).
pub fn apply(store: &Store, id: &str, model: &str, name: Option<&str>) -> Result<Profile> {
    let d = find(id).ok_or_else(|| Error::Invalid(format!("unknown default profile '{id}'")))?;
    let mut p = to_profile(&d, model, name)?;
    // Applying the same default for a second model used to replace the first model's profile.
    if name.map(str::trim).filter(|n| !n.is_empty()).is_none() {
        let existing = store.profiles()?;
        let taken = |n: &str| existing.iter().any(|o| o.name.eq_ignore_ascii_case(n) && !(o.name == n && (o.model.is_empty() || o.model == p.model)));
        if taken(&p.name) {
            p.name = (2..).map(|i| format!("{}-{i}", d.id)).find(|n| !existing.iter().any(|o| o.name.eq_ignore_ascii_case(n))).unwrap_or_default();
        }
    }
    store.save_profile(&p)?;
    Ok(p)
}

fn ctx_text(c: u64) -> String {
    if c >= 1024 && c % 1024 == 0 {
        format!("{}K", c / 1024)
    } else {
        c.to_string()
    }
}

/// The trade-off of any profile in one line, from its biggest choices.
pub fn tradeoff_line(p: &Profile) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(n) = p.parallel.filter(|n| *n > 1) {
        let each = p.context.map(|c| format!(" ({} each)", ctx_text(c))).unwrap_or_default();
        parts.push(match p.total_context() {
            Some(total) if crate::command_import::pooled_context(&p.args) => format!("{n} slots: more output in total, but each turn is slower and they share one pool of {} of context", ctx_text(total)),
            _ => format!("{n} slots: more output in total, but each turn is slower and the context is split {n} ways{each}"),
        });
    }
    match p.thinking {
        Thinking::On => parts.push("thinking on: better on hard questions, but much slower (thinking off ran a 20-page extraction job 4.2 times faster; measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way)".into()),
        Thinking::Default => parts.push("thinking left to the model: speed depends on whether it reasons".into()),
        Thinking::Off => {}
    }
    match p.context {
        Some(c) if c >= 131_072 => parts.push(format!("{} context: long inputs fit, but the cache is large and long prompts take a while to read", ctx_text(c))),
        Some(c) if c <= 8_192 => parts.push(format!("{} context: a small footprint, but long conversations get cut", ctx_text(c))),
        _ => {}
    }
    if let Some(kv) = p.kv_cache.as_deref().filter(|k| !k.eq_ignore_ascii_case("f16") && !k.eq_ignore_ascii_case("f32") && !k.eq_ignore_ascii_case("bf16")) {
        parts.push(format!("{kv} cache: less memory for a small quality cost"));
    }
    match p.gpu_layers {
        GpuLayers::Off => parts.push("no GPU layers: runs on the CPU, much slower".into()),
        GpuLayers::Count(n) => parts.push(format!("{n} GPU layers: a model with more runs the rest on the CPU, slower writing")),
        GpuLayers::Max | GpuLayers::Auto => {}
    }
    if p.cpu_moe.is_some() {
        parts.push("expert weights on the CPU: a bigger MoE model fits, but writing is slower".into());
    }
    if p.draft().is_some() {
        parts.push("a draft model: faster writing when its guesses match, at the cost of its memory".into());
    }
    if parts.is_empty() {
        return match (p.context, p.parallel) {
            (Some(c), Some(1)) => format!("One request at a time with {} of context and thinking off: quick answers, nothing traded for throughput.", ctx_text(c)),
            (Some(c), _) => format!("{} of context, slots left to the engine, thinking off: quick answers.", ctx_text(c)),
            (None, Some(1)) => "One request at a time, context sized by the engine to fit memory, thinking off: quick answers.".into(),
            _ => "Context and slots sized by the engine to fit memory, thinking off: quick answers, nothing tuned by hand.".into(),
        };
    }
    let mut line = parts.join("; ");
    if let Some(first) = line.get(0..1) {
        line = first.to_uppercase() + &line[1..];
    }
    line.push('.');
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_is_valid_and_unique() {
        let all = defaults();
        let fams = families();
        let mut ids: Vec<_> = all.iter().map(|d| d.id.clone()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len(), "unique ids");
        for d in &all {
            assert!(fams.iter().any(|f| f.id == d.family), "{}", d.id);
            assert_eq!(d.profile.name, d.id);
            assert_eq!(d.profile.model, MODEL_PLACEHOLDER);
            assert!(d.profile.validate().is_empty(), "{}: {:?}", d.id, d.profile.validate());
            assert!(!d.tradeoff.is_empty() && !d.why.is_empty());
            for text in d.why.iter().chain(std::iter::once(&d.tradeoff)) {
                assert!(!text.contains('\u{2014}'), "{text}");
            }
            // A family never offers an engine it says it is not for.
            let fam = fams.iter().find(|f| f.id == d.family).unwrap();
            assert!(fam.not_for.iter().all(|n| n.engine != d.engine), "{}", d.id);
        }
        for f in &fams {
            assert!(all.iter().any(|d| d.family == f.id), "{} has templates", f.id);
            assert!(!f.summary.contains('\u{2014}'));
        }
        for fam in ["max-quality", "agents-x4", "fast-chat", "long-documents", "batch-json", "low-memory"] {
            assert!(fams.iter().any(|f| f.id == fam), "{fam}");
        }
    }

    #[test]
    fn measured_facts_are_encoded() {
        // Thinking off everywhere except Max quality.
        for d in defaults() {
            assert_eq!(d.profile.thinking == Thinking::On, d.family == "max-quality", "{}", d.id);
        }
        // Strata never gets more than one slot.
        assert!(defaults().iter().filter(|d| d.engine == EngineKind::Strata).all(|d| d.profile.parallel == Some(1)));
        assert!(find("strata-agents-x4").is_none());
        let lms = find("lmstudio-agents-x4").unwrap();
        assert_eq!((lms.profile.parallel, lms.profile.context), (Some(4), Some(32_768)));
        assert!(lms.tradeoff.contains("1.7 times"));
        assert_eq!(lms.evidence, Evidence::Measured);
        let ll = find("llamacpp-agents-x4").unwrap();
        assert_eq!(ll.profile.kv_cache.as_deref(), Some("q8_0"));
        assert!(ll.why.iter().any(|w| w.contains("74.8")));
        let json = find("lmstudio-batch-json").unwrap();
        assert_eq!(json.profile.temperature, Some(0.0));
        assert!(json.why.iter().any(|w| w.contains("3 of 3")));
        assert!(find("strata-batch-json").unwrap().tradeoff.contains("validate"));
        assert_eq!(find("ollama-agents-x4").unwrap().profile.env.get("OLLAMA_NUM_PARALLEL").map(String::as_str), Some("4"));
        assert_eq!(find("lmstudio-long-documents").unwrap().profile.context, Some(131_072));
        assert_eq!(find("llamacpp-low-memory").unwrap().profile.context, Some(8_192));
        // GPU layers are left to the engine, so llama.cpp can still fit a long context.
        assert!(defaults().iter().all(|d| d.profile.gpu_layers == GpuLayers::Auto));
    }

    #[test]
    fn to_profile_fills_the_model_and_name() {
        let d = find("lmstudio-agents-x4").unwrap();
        let p = to_profile(&d, " qwen3.6-35b-a3b ", None).unwrap();
        assert_eq!(p.name, "lmstudio-agents-x4");
        assert_eq!(p.model, "qwen3.6-35b-a3b");
        assert_eq!(p.lms_load_args()[..6], ["load", "qwen3.6-35b-a3b", "--context-length", "131072", "--parallel", "4"]);
        assert_eq!(to_profile(&d, "m", Some("mine")).unwrap().name, "mine");
        let e = to_profile(&d, MODEL_PLACEHOLDER, None).unwrap_err().to_string();
        assert!(e.contains("model is required"), "{e}");
    }

    #[test]
    fn status_and_restore_plan() {
        let all = defaults();
        let d = find("lmstudio-fast-chat").unwrap();
        let same = to_profile(&d, "m1", None).unwrap();
        let mut changed = to_profile(&find("llamacpp-agents-x4").unwrap(), "C:/m.gguf", None).unwrap();
        changed.parallel = Some(8);
        let unrelated = to_profile(&d, "m2", Some("mine")).unwrap();
        let profiles = vec![same.clone(), changed.clone(), unrelated];
        let hidden = vec!["ollama-low-memory".to_string()];
        let st = status(&all, &profiles, &hidden);
        let get = |id: &str| st.iter().find(|s| s.id == id).unwrap().clone();
        assert_eq!(get("lmstudio-fast-chat"), DefaultStatus { id: "lmstudio-fast-chat".into(), hidden: false, copy: Some("lmstudio-fast-chat".into()), changed: false });
        assert!(get("llamacpp-agents-x4").changed);
        assert!(get("ollama-low-memory").hidden);
        assert_eq!(get("strata-fast-chat").copy, None);

        let (unhide, reset) = plan_restore(&all, &profiles, &hidden);
        assert_eq!(unhide, hidden);
        assert_eq!(reset.len(), 1);
        assert_eq!(reset[0].name, "llamacpp-agents-x4");
        assert_eq!(reset[0].parallel, Some(4));
        assert_eq!(reset[0].model, "C:/m.gguf", "the model is kept");
    }

    #[test]
    fn restore_through_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let mut p = apply(&store, "lmstudio-coding-agent", "qwen3.6-35b-a3b", None).unwrap();
        p.context = Some(4096);
        store.save_profile(&p).unwrap();
        set_hidden(&store, "strata-fast-chat", true).unwrap();
        assert!(set_hidden(&store, "nope", true).is_err());
        assert_eq!(store.settings().unwrap().hidden_defaults, vec!["strata-fast-chat".to_string()]);
        let out = restore(&store).unwrap();
        assert_eq!(out, RestoreOutcome { unhidden: vec!["strata-fast-chat".into()], reset: vec!["lmstudio-coding-agent".into()] });
        assert!(store.settings().unwrap().hidden_defaults.is_empty());
        let back = store.profiles().unwrap().into_iter().find(|x| x.name == "lmstudio-coding-agent").unwrap();
        assert_eq!((back.context, back.model.as_str()), (Some(65_536), "qwen3.6-35b-a3b"));
        // Nothing left to do the second time.
        assert_eq!(restore(&store).unwrap(), RestoreOutcome::default());
    }

    #[test]
    fn a_default_applied_for_a_second_model_gets_its_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let a = apply(&store, "lmstudio-coding-agent", "model-a", None).unwrap();
        let again = apply(&store, "lmstudio-coding-agent", "model-a", None).unwrap();
        assert_eq!(a.name, again.name, "same model: the same profile is updated");
        let b = apply(&store, "lmstudio-coding-agent", "model-b", None).unwrap();
        assert_eq!(b.name, "lmstudio-coding-agent-2");
        let names: Vec<_> = store.profiles().unwrap().into_iter().map(|p| (p.name, p.model)).collect();
        assert!(names.contains(&("lmstudio-coding-agent".into(), "model-a".into())), "{names:?}");
        assert!(names.contains(&("lmstudio-coding-agent-2".into(), "model-b".into())));
    }

    #[test]
    fn profile_names_differing_only_in_case_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let mut p = to_profile(&find("lmstudio-fast-chat").unwrap(), "m", Some("coder")).unwrap();
        store.save_profile(&p).unwrap();
        p.name = "Coder".into();
        assert!(store.save_profile(&p).unwrap_err().to_string().contains("already exists"));
    }

    #[test]
    fn tradeoff_lines() {
        let base = to_profile(&find("lmstudio-fast-chat").unwrap(), "m", None).unwrap();
        assert!(tradeoff_line(&base).starts_with("One request at a time with 16K"));
        let mut many = base.clone();
        many.parallel = Some(4);
        many.context = Some(32_768);
        many.thinking = Thinking::On;
        let pooled = Profile { context: Some(8192), args: vec!["-kvu".into()], ..many.clone() };
        assert!(tradeoff_line(&pooled).contains(&format!("one pool of {}K", 8 * many.parallel.unwrap())), "{}", tradeoff_line(&pooled));
        let line = tradeoff_line(&many);
        assert!(line.starts_with("4 slots: more output in total"), "{line}");
        assert!(line.contains("thinking on") && line.ends_with('.'));
        let mut small = base.clone();
        small.context = Some(8192);
        small.kv_cache = Some("q8_0".into());
        small.gpu_layers = GpuLayers::Count(20);
        let l = tradeoff_line(&small);
        assert!(l.contains("8K context") && l.contains("q8_0 cache") && l.contains("20 GPU layers"), "{l}");
        assert!(!l.contains('\u{2014}'));
        let auto = Profile { name: "a".into(), model: "m".into(), ..Profile::default() };
        assert!(tradeoff_line(&auto).starts_with("Context and slots sized by the engine"), "{}", tradeoff_line(&auto));
        let mut moe = auto.clone();
        moe.cpu_moe = Some(crate::profiles::CpuMoe::All);
        assert!(tradeoff_line(&moe).starts_with("Expert weights on the CPU"), "{}", tradeoff_line(&moe));
    }

    #[test]
    fn copies_made_with_max_gpu_layers_still_match() {
        let d = find("lmstudio-fast-chat").unwrap();
        let mut old = to_profile(&d, "m", None).unwrap();
        old.gpu_layers = GpuLayers::Max;
        assert!(same_settings(&d.profile, &old), "templates said max before 0.5.1");
        old.gpu_layers = GpuLayers::Off;
        assert!(!same_settings(&d.profile, &old));
    }

    /// Keeps the browser preview's copy (`src/test/defaults-fixture.json`) in step with this
    /// table. Regenerate with `ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core defaults`.
    #[test]
    fn preview_fixture_is_current() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/test/defaults-fixture.json");
        let want = serde_json::to_string_pretty(&serde_json::json!({ "families": families(), "defaults": defaults() })).unwrap() + "\n";
        if std::env::var_os("ANVIL_WRITE_FIXTURES").is_some() {
            std::fs::write(&path, &want).unwrap();
        }
        let have = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        assert!(have == want, "src/test/defaults-fixture.json is stale: run ANVIL_WRITE_FIXTURES=1 cargo test -p anvil-core defaults");
    }
}
