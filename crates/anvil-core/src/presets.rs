//! Recommended starting profiles per engine and use case, built from measurements on the
//! author's PC (RTX 5090, Qwen3.6 35B A3B, 2026-11-28, `local-llm-benchmarks`). Each measured
//! reason says "Measured on the author's RTX 5090 PC, <date>, n=<count>":
//!
//! - Thinking off made a 20-page extraction job 4.2 times faster at similar accuracy (n=1 job
//!   each way), so every preset starts with thinking off.
//! - LM Studio wrote 1.7 times more in total with four requests at once (n=2 rounds), and held a
//!   JSON schema on the first try 3 of 3 times (it enforces schemas by grammar).
//! - Strata 0.2.21 gained nothing from parallel slots (4 slots was slower) and did not enforce
//!   schemas, so its presets use one slot and say to validate JSON.
//! - 16K context lost the longest documents in a real job; 32K per request is the floor for
//!   extraction.
//!
//! Engines without measurements here (llama.cpp, Ollama) get conservative values and say so.
//! Bionic and Strata's own presets are covered by guidance (`guides`) and a read-only listing
//! (`parse_strata_presets`), never by changing their files.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::engines::EngineKind;
use crate::profiles::{GpuLayers, Profile, Thinking};
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum UseCase {
    /// Coding agents: Claude Code, OpenCode, Cline.
    Agent,
    Chat,
    /// Many short jobs returning JSON.
    Extraction,
    LongDocuments,
}

impl UseCase {
    pub fn label(self) -> &'static str {
        match self {
            UseCase::Agent => "Agent and coding",
            UseCase::Chat => "Chat",
            UseCase::Extraction => "Batch extraction (JSON)",
            UseCase::LongDocuments => "Long documents",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Preset {
    /// Also the default profile name, e.g. `lmstudio-extraction`.
    pub id: String,
    pub engine: EngineKind,
    pub use_case: UseCase,
    pub title: String,
    pub summary: String,
    /// Context per slot.
    pub context: u64,
    pub parallel: u32,
    pub thinking: Thinking,
    pub kv_cache: Option<String>,
    pub flash_attention: Option<bool>,
    pub temperature: Option<f64>,
    pub port: Option<u16>,
    /// Why these values, as sentences. Says when a value is measured and when it is a guess.
    pub why: Vec<String>,
    /// Which integration fits (`claude-code`, `opencode`...), when one does.
    pub tools: Vec<String>,
}

struct P {
    engine: EngineKind,
    use_case: UseCase,
    context: u64,
    parallel: u32,
    kv: Option<&'static str>,
    fa: Option<bool>,
    temp: Option<f64>,
    port: Option<u16>,
    summary: &'static str,
    why: &'static [&'static str],
}

const THINKING_OFF: &str = "Thinking off: a 20-page extraction job ran 4.2 times faster with it off, at similar accuracy (Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job each way). Switch it on for hard reasoning.";
const UNMEASURED: &str = "Not measured on the author's PC yet: a sensible start, not a tuned value.";

fn table() -> Vec<P> {
    use EngineKind::*;
    use UseCase::*;
    vec![
        // LM Studio: measured.
        P { engine: LmStudio, use_case: Agent, context: 65_536, parallel: 1, kv: None, fa: None, temp: None, port: None,
            summary: "Claude Code, OpenCode or Cline against LM Studio's server",
            why: &["64K per request fits Claude Code's large prompt and leaves room to work; LM Studio's guide asks for more than 25K.", "One slot: an agent sends one request at a time, so the whole context goes to it."] },
        P { engine: LmStudio, use_case: Chat, context: 32_768, parallel: 1, kv: None, fa: None, temp: Some(0.7), port: None,
            summary: "One person chatting, in Bionic, LM Studio or Open WebUI",
            why: &["32K keeps a long conversation without spending memory on slots nobody uses."] },
        P { engine: LmStudio, use_case: Extraction, context: 32_768, parallel: 4, kv: None, fa: None, temp: Some(0.0), port: None,
            summary: "Many JSON jobs at once with a response_format schema",
            why: &["4 slots: LM Studio wrote 1.7 times more in total with four requests at once, and a 20-page job fell from 13.5 to 8.2 minutes. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests and 1 job.",
                   "LM Studio enforces JSON schemas by grammar: 3 of 3 answers held the schema on the first try. Measured on the author's RTX 5090 PC, 2026-11-28, n=3.",
                   "32K per request: 16K lost the longest documents and was slower through retries. Measured on the author's RTX 5090 PC, 2026-11-28, n=1 job of 20 pages.",
                   "Temperature 0 for repeatable answers."] },
        P { engine: LmStudio, use_case: LongDocuments, context: 131_072, parallel: 1, kv: None, fa: None, temp: Some(0.3), port: None,
            summary: "Reading one long document or a large codebase",
            why: &["128K in one slot. Check the fit on the Models page first: the KV cache grows with context.", "LM Studio read prompts at 7.2K tok/s at 4K and 8.2K at 16K (Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs per prompt size): a 100K-token document takes over ten seconds before the first word."] },
        // Strata: measured.
        P { engine: Strata, use_case: Agent, context: 32_768, parallel: 1, kv: None, fa: None, temp: None, port: Some(8080),
            summary: "Claude Code or OpenCode against strata serve",
            why: &["32K with one slot is the setup Strata's own `strata connect claude-code` was tested with.", "One slot: Strata 0.2.21 did not gain from parallel slots, and 4 slots made single requests slower. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests."] },
        P { engine: Strata, use_case: Chat, context: 32_768, parallel: 1, kv: None, fa: None, temp: Some(0.7), port: Some(8080),
            summary: "One person chatting; Strata's drafting makes short answers fast",
            why: &["Strata wrote short answers up to 35% faster than LM Studio on the same file with thinking off. Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs per engine."] },
        P { engine: Strata, use_case: Extraction, context: 32_768, parallel: 1, kv: None, fa: None, temp: Some(0.0), port: Some(8080),
            summary: "JSON jobs one at a time; validate every answer",
            why: &["One slot: four requests at once were queued, not sped up. Measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests.",
                   "Strata 0.2.21 does not enforce JSON schemas: 0 of 3 answers held the schema on the first try (Measured on the author's RTX 5090 PC, 2026-11-28, n=3). Validate and retry, or use LM Studio for schema-bound batches."] },
        P { engine: Strata, use_case: LongDocuments, context: 131_072, parallel: 1, kv: None, fa: None, temp: Some(0.3), port: Some(8080),
            summary: "One long document; needs a Strata run config made for 128K",
            why: &["Strata reads long prompts fast: 9.2K tok/s at 16K (Measured on the author's RTX 5090 PC, 2026-11-28, n=3 runs).", "The context comes from Strata's run config; pick a 128K one (for example a `-128k` preset)."] },
        // llama.cpp: not measured on the author's PC.
        P { engine: LlamaCpp, use_case: Agent, context: 65_536, parallel: 1, kv: Some("q8_0"), fa: Some(true), temp: None, port: Some(8080),
            summary: "Claude Code against llama-server (needs --jinja and a tolerant template for Qwen)",
            why: &["q8_0 KV cache halves the cache memory of 64K with little quality loss.", UNMEASURED] },
        P { engine: LlamaCpp, use_case: Chat, context: 32_768, parallel: 1, kv: None, fa: Some(true), temp: Some(0.7), port: Some(8080),
            summary: "One person chatting through llama-server",
            why: &[UNMEASURED] },
        P { engine: LlamaCpp, use_case: Extraction, context: 32_768, parallel: 4, kv: Some("q8_0"), fa: Some(true), temp: Some(0.0), port: Some(8080),
            summary: "Many JSON jobs at once; llama-server enforces json_schema by grammar",
            why: &["LM Studio runs on llama.cpp and gained 1.7 times with 4 slots; llama-server should behave alike, but this exact setup is unmeasured.", "Total context is 4 x 32K = 128K, hence the q8_0 cache."] },
        P { engine: LlamaCpp, use_case: LongDocuments, context: 131_072, parallel: 1, kv: Some("q8_0"), fa: Some(true), temp: Some(0.3), port: Some(8080),
            summary: "One long document through llama-server",
            why: &[UNMEASURED] },
        // Ollama: not measured on the author's PC.
        P { engine: Ollama, use_case: Agent, context: 65_536, parallel: 1, kv: None, fa: None, temp: None, port: None,
            summary: "Claude Code against Ollama (`ollama launch claude` does the same)",
            why: &["Ollama's guide asks for 64K or more for Claude Code; its default context is much smaller.", UNMEASURED] },
        P { engine: Ollama, use_case: Chat, context: 32_768, parallel: 1, kv: None, fa: None, temp: Some(0.7), port: None,
            summary: "One person chatting through Ollama",
            why: &[UNMEASURED] },
    ]
}

pub fn presets() -> Vec<Preset> {
    table()
        .into_iter()
        .map(|p| {
            let slug = serde_json::to_value(p.engine).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
            let uc = serde_json::to_value(p.use_case).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
            let mut why = vec![THINKING_OFF.to_string()];
            why.extend(p.why.iter().map(|w| w.to_string()));
            let tools = match p.use_case {
                UseCase::Agent => vec!["claude-code", "opencode", "cline"],
                UseCase::Chat => vec!["open-webui", "continue", "zed"],
                UseCase::Extraction => vec!["python", "typescript", "curl"],
                UseCase::LongDocuments => vec!["open-webui", "python"],
            };
            Preset {
                id: format!("{slug}-{uc}"),
                engine: p.engine,
                use_case: p.use_case,
                title: format!("{}: {}", p.engine.display_name(), p.use_case.label()),
                summary: p.summary.to_string(),
                context: p.context,
                parallel: p.parallel,
                thinking: Thinking::Off,
                kv_cache: p.kv.map(String::from),
                flash_attention: p.fa,
                temperature: p.temp,
                port: p.port,
                why,
                tools: tools.into_iter().map(String::from).collect(),
            }
        })
        .collect()
}

pub fn find(id: &str) -> Option<Preset> {
    presets().into_iter().find(|p| p.id == id)
}

/// A profile from a preset: `model` is the engine's model id (LM Studio key, Ollama tag, Strata
/// model id or run config, GGUF path for llama.cpp). `name` defaults to `<preset id>`.
/// Returns `Error::Invalid` with the validation problems when the result would not be valid.
pub fn to_profile(preset: &Preset, model: &str, name: Option<&str>) -> Result<Profile> {
    let name = name.map(str::trim).filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| preset.id.clone());
    let p = Profile {
        name,
        engine: preset.engine,
        model: model.trim().to_string(),
        context: Some(preset.context),
        parallel: Some(preset.parallel),
        // Auto: llama.cpp's --fit can still move layers to the CPU when the context needs room.
        gpu_layers: GpuLayers::Auto,
        kv_cache: preset.kv_cache.clone(),
        flash_attention: preset.flash_attention,
        thinking: preset.thinking.clone(),
        port: preset.port,
        temperature: preset.temperature,
        extra: BTreeMap::new(),
        args: vec![],
        env: BTreeMap::new(),
        ..Profile::default()
    };
    let problems = p.validate();
    if problems.is_empty() {
        Ok(p)
    } else {
        Err(Error::Invalid(problems.join("; ")))
    }
}

/// Step-by-step advice for apps Anvil does not configure itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Guide {
    pub id: String,
    pub title: String,
    pub engine: Option<EngineKind>,
    pub steps: Vec<String>,
}

pub fn guides() -> Vec<Guide> {
    let g = |id: &str, title: &str, engine: Option<EngineKind>, steps: &[&str]| Guide {
        id: id.into(),
        title: title.into(),
        engine,
        steps: steps.iter().map(|s| s.to_string()).collect(),
    };
    vec![
        g(
            "bionic",
            "Bionic (LM Studio's agent app)",
            Some(EngineKind::LmStudio),
            &[
                "Bionic runs on LM Studio's engine: it uses the models LM Studio has, with the load settings LM Studio gives them. Anvil does not edit Bionic's files.",
                "Apply an LM Studio preset here (Agent and coding for tool use, Chat for conversation) and start it, then pick the same model in Bionic's model picker.",
                "Turn thinking off in that model's settings in LM Studio for extraction and tool-heavy work; leave it on only for hard reasoning.",
                "Speeds Bionic shows come from LM Studio's own counters, with thinking tokens included: compare them only with runs that had the same thinking state.",
                "To reach the same model from other tools while Bionic is open, use LM Studio's server address (http://127.0.0.1:1234 by default) on the Integrations page.",
            ],
        ),
        g(
            "strata",
            "Strata presets and connect",
            Some(EngineKind::Strata),
            &[
                "Strata keeps its own tuned presets (`strata presets list`); Anvil lists them read-only. Start one with `strata launch --preset \"<name>\"`.",
                "`strata connect <app>` prints a setup its maker tested for Claude Code, OpenCode, Cline and others; the Integrations page shows it next to Anvil's when Strata is installed. `--write` saves it with a backup.",
                "Keep one slot (`--parallel 1`): version 0.2.21 gained nothing from more (measured on the author's RTX 5090 PC, 2026-11-28, n=2 rounds of 4 requests).",
                "Strata does not enforce JSON schemas: validate every JSON answer and retry.",
            ],
        ),
        g(
            "lmstudio",
            "LM Studio server",
            Some(EngineKind::LmStudio),
            &[
                "Start the server in LM Studio (Developer tab) or with `lms server start`; Anvil's presets load the model with `lms load`.",
                "The same port serves the OpenAI API (/v1/chat/completions) and the Anthropic one (/v1/messages) that Claude Code uses.",
                "For Qwen models used by Claude Code, paste the tolerant template (Integrations > Tolerant template) into the model's Prompt Template setting.",
            ],
        ),
    ]
}

/// One entry of `strata presets list --output json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StrataPreset {
    pub name: String,
    pub model: Option<String>,
    pub context: Option<u64>,
    /// Strata's "use" choice (`coding`, `chat`...).
    pub use_case: Option<String>,
    pub active: bool,
    pub decode_tok_s: Option<f64>,
    pub gain_pct: Option<f64>,
}

/// Parse `strata presets list --output json`:
/// `{"ok": true, "presets": [{"name", "active", "choices": {"context", "model", "use"}, "decode_tok_s", "gain_pct"}]}`.
/// Entries without a string `name` are skipped; `ok` must be true.
pub fn parse_strata_presets(json_text: &str) -> Result<Vec<StrataPreset>> {
    let v: Value = serde_json::from_str(json_text)?;
    if v.get("ok").and_then(Value::as_bool) != Some(true) {
        let msg = v.get("error").or_else(|| v.get("message")).and_then(Value::as_str).unwrap_or("strata presets failed");
        return Err(Error::Parse(msg.to_string()));
    }
    let list = v.get("presets").and_then(Value::as_array).ok_or_else(|| Error::Parse("missing presets array".into()))?;
    Ok(list
        .iter()
        .filter_map(|p| {
            let choices = p.get("choices");
            let c = |k: &str| choices.and_then(|c| c.get(k));
            Some(StrataPreset {
                name: p.get("name")?.as_str()?.to_string(),
                model: c("model").and_then(Value::as_str).filter(|m| !m.is_empty()).map(String::from),
                context: c("context").and_then(Value::as_u64),
                use_case: c("use").and_then(Value::as_str).map(String::from),
                active: p.get("active").and_then(Value::as_bool).unwrap_or(false),
                decode_tok_s: p.get("decode_tok_s").and_then(Value::as_f64),
                gain_pct: p.get("gain_pct").and_then(Value::as_f64),
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_preset_is_valid_with_thinking_off() {
        let all = presets();
        assert_eq!(all.len(), 14);
        let mut ids: Vec<_> = all.iter().map(|p| p.id.clone()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len(), "unique ids");
        for p in &all {
            assert_eq!(p.thinking, Thinking::Off, "{}", p.id);
            assert!(p.why[0].contains("4.2 times"));
            let prof = to_profile(p, "some-model", None).unwrap();
            assert_eq!(prof.name, p.id);
            assert!(prof.validate().is_empty());
            for w in &p.why {
                assert!(!w.contains('\u{2014}'), "{w}");
            }
        }
    }

    #[test]
    fn measured_facts_are_encoded() {
        let lms = find("lmstudio-extraction").unwrap();
        assert_eq!((lms.parallel, lms.context, lms.temperature), (4, 32_768, Some(0.0)));
        assert!(lms.why.iter().any(|w| w.contains("1.7 times")));
        assert!(lms.why.iter().any(|w| w.contains("grammar")));
        let st = find("strata-extraction").unwrap();
        assert_eq!(st.parallel, 1);
        assert!(st.why.iter().any(|w| w.contains("does not enforce")));
        assert!(presets().iter().filter(|p| p.engine == EngineKind::Strata).all(|p| p.parallel == 1));
        assert_eq!(find("lmstudio-agent").unwrap().context, 65_536);
        assert_eq!(find("strata-agent").unwrap().context, 32_768);
        assert_eq!(find("lmstudio-long-documents").unwrap().context, 131_072);
        assert!(find("llamacpp-chat").unwrap().why.iter().any(|w| w == UNMEASURED));
        assert!(find("lmstudio-agent").unwrap().tools.contains(&"claude-code".to_string()));
        assert!(find("nope").is_none());
    }

    #[test]
    fn to_profile_names_and_validation() {
        let p = find("lmstudio-agent").unwrap();
        let prof = to_profile(&p, " qwen3.6-35b-a3b ", Some("my-agent")).unwrap();
        assert_eq!(prof.name, "my-agent");
        assert_eq!(prof.model, "qwen3.6-35b-a3b");
        assert_eq!(prof.engine, EngineKind::LmStudio);
        assert_eq!(prof.lms_load_args()[..6], ["load", "qwen3.6-35b-a3b", "--context-length", "65536", "--parallel", "1"]);
        let ll = to_profile(&find("llamacpp-extraction").unwrap(), "m.gguf", Some("  ")).unwrap();
        assert_eq!(ll.name, "llamacpp-extraction");
        assert_eq!(ll.total_context(), Some(131_072));
        let e = to_profile(&p, "", Some("bad name")).unwrap_err().to_string();
        assert!(e.contains("model is required") && e.contains("name may only contain"), "{e}");
    }

    #[test]
    fn guides_cover_bionic_and_strata() {
        let g = guides();
        let b = g.iter().find(|x| x.id == "bionic").unwrap();
        assert_eq!(b.engine, Some(EngineKind::LmStudio));
        assert!(b.steps.iter().any(|s| s.contains("thinking off")));
        assert!(g.iter().any(|x| x.id == "strata"));
        assert!(g.iter().flat_map(|x| &x.steps).all(|s| !s.contains('\u{2014}')));
    }

    #[test]
    fn strata_presets_listing() {
        let json = r#"{"schema_version": 1, "ok": true, "presets": [
          {"id": "4376", "name": "deepseek41-coding-32k-fast", "active": true,
           "choices": {"context": 32768, "model": "deepseek-v4.1-flash", "model_file": "", "use": "coding"},
           "gain_pct": 0.0, "decode_tok_s": 25.4},
          {"name": "bare", "choices": {"model": ""}},
          {"id": "no-name"}]}"#;
        let p = parse_strata_presets(json).unwrap();
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].name, "deepseek41-coding-32k-fast");
        assert_eq!(p[0].context, Some(32_768));
        assert_eq!(p[0].use_case.as_deref(), Some("coding"));
        assert!(p[0].active);
        assert_eq!(p[0].decode_tok_s, Some(25.4));
        assert_eq!(p[1].model, None);
        assert!(!p[1].active);
        assert!(parse_strata_presets(r#"{"ok": false, "error": "x"}"#).is_err());
        assert!(parse_strata_presets(r#"{"ok": true}"#).is_err());
    }
}
