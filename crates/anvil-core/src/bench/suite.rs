//! The standardized suites. Prompts are generated deterministically so every machine and engine
//! gets byte-identical input for a given scenario.
//!
//! Every scenario runs at least 3 rounds, so the noise check (`runner::assess`) can judge it, and
//! the default suite (Quick) runs 5, as llama-bench does by default. Quick stays about a minute by
//! running fewer scenarios rather than fewer rounds.

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Scenario {
    pub id: String,
    pub description: String,
    /// Approximate prompt size in tokens (4 characters per token).
    pub prompt_tokens: u32,
    pub max_tokens: u32,
    /// Requests in flight at once.
    pub concurrency: u32,
    /// Measured rounds (each round sends `concurrency` requests).
    pub repeats: u32,
    /// A long-output scenario measured at a fixed length: `ignore_eos` is sent where the engine
    /// honours it, and a request that ends under 80% of `max_tokens` is flagged as ended early.
    #[serde(default)]
    pub fixed_output: bool,
}

/// Engines whose OpenAI-compatible chat endpoint honours `ignore_eos: true` (generate until
/// `max_tokens`, as llama-bench `-n` does), checked against each project's source:
///
/// - llama.cpp `llama-server`: `/v1/chat/completions` copies fields it does not map itself into
///   the completion parameters (`oaicompat_chat_params_parse`, tools/server/server-common.cpp),
///   and `ignore_eos` adds the end-of-generation tokens to the logit bias
///   (tools/server/server-schema.cpp). llamafile serves the same server code (its `/props` lists
///   `ignore_eos` among the generation settings) and llama-swap passes the body to its upstream
///   unchanged, usually llama-server.
/// - vLLM: `ChatCompletionRequest.ignore_eos` (vllm/entrypoints/openai/chat_completion/protocol.py).
/// - SGLang: `ChatCompletionRequest.ignore_eos` (python/sglang/srt/entrypoints/openai/protocol.py).
/// - TabbyAPI: `ban_eos_token`, with `ignore_eos` as an accepted alias (common/sampling.py).
/// - Magnitude: `ChatCompletionRequest.ignore_eos` (inference/engine/serving/src/chat.rs); a real
///   0.3.48 server generated the full `max_tokens` with it.
/// - LocalAI: `ignore_eos` is part of its request schema (core/schema/prediction.go).
///
/// Not sent elsewhere: Ollama's OpenAI compatibility lists its supported fields and
/// `ignore_eos` is not one of them, LM Studio documents no such field, KoboldCpp uses its own
/// `ban_eos_token`, and a hosted OpenAI-style API may refuse an unknown field outright.
pub fn honours_ignore_eos(engine: EngineKind) -> bool {
    matches!(
        engine,
        EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::LlamaSwap | EngineKind::Vllm | EngineKind::Sglang | EngineKind::TabbyApi | EngineKind::LocalAi | EngineKind::Magnitude
    )
}

/// Request body fields for one request of `sc` on `engine`: `{"ignore_eos": true}` for a
/// fixed-length scenario on an engine that honours it, otherwise nothing.
pub fn length_fields(sc: &Scenario, engine: EngineKind) -> serde_json::Value {
    if sc.fixed_output && honours_ignore_eos(engine) {
        serde_json::json!({"ignore_eos": true})
    } else {
        serde_json::json!({})
    }
}

/// A request of a fixed-length scenario that produced under 80% of `max_tokens` ended early.
pub fn ended_early(sc: &Scenario, output_tokens: u64) -> bool {
    sc.fixed_output && (output_tokens as f64) < 0.8 * sc.max_tokens as f64
}

/// The scenario as run on `engine`: a fixed-length scenario says "exactly" only where the
/// engine can be told to ignore the end of text, and "up to" everywhere else.
pub fn describe(sc: &Scenario, engine: EngineKind) -> String {
    if !sc.fixed_output {
        return sc.description.clone();
    }
    if honours_ignore_eos(engine) {
        format!("Short prompt, exactly {} tokens out (end of text ignored)", sc.max_tokens)
    } else {
        format!("Short prompt, up to {} tokens out (this engine cannot fix the length; shorter answers are flagged)", sc.max_tokens)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Suite {
    pub id: String,
    pub name: String,
    pub description: String,
    pub scenarios: Vec<Scenario>,
}

fn sc(id: &str, description: &str, prompt_tokens: u32, max_tokens: u32, concurrency: u32, repeats: u32) -> Scenario {
    Scenario { id: id.into(), description: description.into(), prompt_tokens, max_tokens, concurrency, repeats, fixed_output: false }
}

/// A long-output scenario: up to `max_tokens`, fixed at that length where the engine allows.
fn long(id: &str, max_tokens: u32, repeats: u32) -> Scenario {
    Scenario {
        fixed_output: true,
        ..sc(id, &format!("Short prompt, up to {max_tokens} tokens out (exactly {max_tokens} where the engine can ignore the end of text)"), 64, max_tokens, 1, repeats)
    }
}

pub fn suites() -> Vec<Suite> {
    vec![
        Suite {
            id: "quick".into(),
            name: "Quick".into(),
            description: "About a minute on a mid-range GPU: short chat and a 4K prompt, 5 runs each. Parallel requests are in Standard and the parallel sweep.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 5),
                sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5),
            ],
        },
        Suite {
            id: "standard".into(),
            name: "Standard".into(),
            description: "Several minutes: decode, long output, 4K and 16K prefill, 4 parallel requests.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 5),
                long("long-output", 1024, 5),
                sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5),
                sc("prefill-16k", "16K-token prompt, up to 128 tokens out", 16384, 128, 1, 3),
                sc("parallel-4", "Four short requests at once, up to 256 tokens each", 64, 256, 4, 5),
            ],
        },
        Suite {
            id: "deep".into(),
            name: "Deep".into(),
            description: "Ten minutes or more: adds 32K prefill and 8 parallel requests. Needs about 36K of context per request.".into(),
            scenarios: vec![
                sc("chat", "Short prompt, up to 256 tokens out", 64, 256, 1, 8),
                long("long-output", 2048, 5),
                sc("prefill-4k", "4K-token prompt, up to 128 tokens out", 4096, 128, 1, 5),
                sc("prefill-16k", "16K-token prompt, up to 128 tokens out", 16384, 128, 1, 3),
                sc("prefill-32k", "32K-token prompt, up to 128 tokens out", 32768, 128, 1, 3),
                sc("parallel-4", "Four short requests at once, up to 256 tokens each", 64, 256, 4, 5),
                sc("parallel-8", "Eight short requests at once, up to 256 tokens each", 64, 256, 8, 5),
            ],
        },
    ]
}

pub fn suite(id: &str) -> Option<Suite> {
    suites().into_iter().find(|s| s.id == id)
}

/// The parallel-slot sweep: short requests at each concurrency level, one scenario per level
/// (`parallel-1`, `parallel-2`, ...). Levels are cleaned (1..=64, sorted, unique).
pub fn parallel_sweep(levels: &[u32]) -> Suite {
    let mut l: Vec<u32> = levels.iter().copied().filter(|n| (1..=64).contains(n)).collect();
    l.sort_unstable();
    l.dedup();
    if l.is_empty() {
        l = vec![1, 2, 4, 8];
    }
    Suite {
        id: "parallel-sweep".into(),
        name: "Parallel sweep".into(),
        description: format!("Short requests {} at a time: total throughput against concurrency.", l.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ")),
        scenarios: l
            .iter()
            .map(|&n| sc(&format!("parallel-{n}"), &format!("{n} short request{} at once", if n == 1 { "" } else { "s" }), 64, 256, n, 3))
            .collect(),
    }
}

/// The largest per-request context a suite needs (prompt + output), with 10% headroom.
pub fn context_needed(s: &Suite) -> u32 {
    s.scenarios.iter().map(|x| x.prompt_tokens + x.max_tokens).max().unwrap_or(0) * 11 / 10
}

const CORPUS: &[&str] = &[
    "The archive kept its records in long rows of numbered drawers.",
    "Each drawer held cards that described a shipment, its weight, and the dock where it landed.",
    "Clerks wrote the cards by hand and checked them twice before filing.",
    "In winter the harbor froze near the eastern piers, so ships waited offshore.",
    "The ledger for that season shows delays of four to nine days.",
    "Grain, timber and wool made up most of the cargo, with some machine parts from inland foundries.",
    "A new crane arrived in the spring and cut unloading time almost in half.",
    "The harbor master noted that the crane needed two operators and a mechanic on every shift.",
];

/// Characters per token the prompts are sized with when the server cannot count them.
pub const CHARS_PER_TOKEN: f64 = 4.0;

/// A deterministic prompt of roughly `tokens` tokens. `request_index` makes each request distinct so no
/// engine can serve it from a prompt cache. The text asks for a summary so models answer in prose.
pub fn prompt(tokens: u32, request_index: u32) -> String {
    prompt_sized(tokens, request_index, CHARS_PER_TOKEN)
}

/// [`prompt`] sized with a measured characters-per-token ratio (from the server's tokenizer).
pub fn prompt_sized(tokens: u32, request_index: u32, chars_per_token: f64) -> String {
    let ratio = if chars_per_token.is_finite() && chars_per_token >= 1.0 { chars_per_token.min(12.0) } else { CHARS_PER_TOKEN };
    let target_chars = ((tokens.max(16) as f64) * ratio).round() as usize;
    let mut s = format!("Request {request_index}. Read the notes below, then write a detailed summary of them.\n\n");
    let mut i = request_index as usize;
    while s.len() < target_chars {
        s.push_str(CORPUS[i % CORPUS.len()]);
        s.push(' ');
        if i % 5 == 4 {
            s.push_str(&format!("(note {})\n", i));
        }
        i += 1;
    }
    s.truncate(target_chars);
    s.push_str("\n\nSummary:");
    s
}

/// The prompt of a long-output scenario: the same notes, asking for a long continuation so a
/// model that cannot be told to ignore the end of text still tends to write to the limit.
pub fn long_prompt(tokens: u32, request_index: u32, max_tokens: u32) -> String {
    let words = (max_tokens as f64 * 0.75).round() as u32;
    prompt(tokens, request_index).replacen(
        "then write a detailed summary of them.",
        &format!("then continue them with new numbered notes in the same style. Write at least {words} words and do not stop early."),
        1,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suites_exist_and_ids_are_unique() {
        let all = suites();
        assert_eq!(all.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["quick", "standard", "deep"]);
        for s in &all {
            let mut ids: Vec<_> = s.scenarios.iter().map(|x| &x.id).collect();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), s.scenarios.len());
        }
        assert!(suite("quick").is_some());
        assert!(suite("nope").is_none());
    }

    #[test]
    fn prompts_are_deterministic_and_sized() {
        assert_eq!(prompt(4096, 1), prompt(4096, 1));
        assert_ne!(prompt(64, 1), prompt(64, 2));
        let p = prompt(4096, 7);
        let approx = p.len() / 4;
        assert!((4000..4200).contains(&approx), "{approx}");
    }

    #[test]
    fn sweep_levels() {
        let s = parallel_sweep(&[8, 1, 4, 2, 2, 0]);
        assert_eq!(s.scenarios.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["parallel-1", "parallel-2", "parallel-4", "parallel-8"]);
        assert_eq!(s.scenarios[3].concurrency, 8);
        assert_eq!(parallel_sweep(&[]).scenarios.len(), 4);
    }

    #[test]
    fn context_for_suites() {
        assert_eq!(context_needed(&suite("quick").unwrap()), (4096 + 128) * 11 / 10);
    }

    #[test]
    fn every_scenario_runs_enough_rounds_for_the_noise_check() {
        for s in suites() {
            for x in &s.scenarios {
                assert!(x.repeats >= 3, "{}/{} runs {} rounds", s.id, x.id, x.repeats);
            }
        }
        // The default suite runs 5 of each, as llama-bench does, and stays short by having two
        // scenarios: 1 920 tokens of output and about 21K tokens of prompt in all.
        let quick = suite("quick").unwrap();
        assert!(quick.scenarios.iter().all(|x| x.repeats >= 5));
        let out: u32 = quick.scenarios.iter().map(|x| x.max_tokens * x.repeats * x.concurrency).sum();
        let prompt: u32 = quick.scenarios.iter().map(|x| x.prompt_tokens * x.repeats * x.concurrency).sum();
        assert_eq!((out, prompt), (1920, 20800));
        assert!(parallel_sweep(&[1, 2]).scenarios.iter().all(|x| x.repeats >= 3));
    }

    #[test]
    fn ignore_eos_goes_only_to_engines_that_honour_it() {
        let std = suite("standard").unwrap();
        let long = std.scenarios.iter().find(|x| x.id == "long-output").unwrap();
        let chat = std.scenarios.iter().find(|x| x.id == "chat").unwrap();
        assert!(long.fixed_output && !chat.fixed_output);
        for e in [EngineKind::LlamaCpp, EngineKind::Llamafile, EngineKind::LlamaSwap, EngineKind::Vllm, EngineKind::Sglang, EngineKind::TabbyApi, EngineKind::LocalAi, EngineKind::Magnitude] {
            assert_eq!(length_fields(long, e), serde_json::json!({"ignore_eos": true}), "{e:?}");
            assert!(describe(long, e).contains("exactly 1024"));
        }
        for e in [EngineKind::LmStudio, EngineKind::Ollama, EngineKind::KoboldCpp, EngineKind::OpenAiCompatible, EngineKind::MlxLm, EngineKind::Strata] {
            assert_eq!(length_fields(long, e), serde_json::json!({}), "{e:?}");
            assert!(describe(long, e).contains("up to 1024"), "renamed honestly where the length cannot be fixed");
        }
        assert_eq!(length_fields(chat, EngineKind::LlamaCpp), serde_json::json!({}), "only long-output scenarios");
    }

    #[test]
    fn ended_early_is_under_80_percent_of_a_fixed_target() {
        let l = long("long-output", 1024, 5);
        assert!(ended_early(&l, 600));
        assert!(!ended_early(&l, 820));
        assert!(!ended_early(&sc("chat", "", 64, 256, 1, 5), 10), "only fixed-length scenarios");
        let p = long_prompt(64, 3, 1024);
        assert!(p.contains("at least 768 words") && !p.contains("summary of them"));
        assert_eq!(long_prompt(64, 3, 1024), p);
    }

    #[test]
    fn sized_prompts_follow_the_ratio() {
        let a = prompt_sized(4096, 7, 3.0);
        assert!((12_000..12_400).contains(&a.len()), "{}", a.len());
        assert_eq!(prompt_sized(4096, 7, CHARS_PER_TOKEN), prompt(4096, 7));
        assert_eq!(prompt_sized(4096, 7, f64::NAN), prompt(4096, 7), "a bad ratio falls back to the estimate");
    }
}
