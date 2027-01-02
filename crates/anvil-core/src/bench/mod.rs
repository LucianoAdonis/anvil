//! Standardized benchmarks against any OpenAI-compatible endpoint.
//!
//! A run is: one engine + one model + fixed settings (profile overrides, thinking state) + one
//! suite. Every request is streamed so time to first token, prefill and decode speed come from the
//! client clock; engine-reported timings (llama.cpp `timings`) are kept next to them when present.

pub mod agents;
pub mod capacity;
pub mod codecheck;
pub mod cost;
pub mod decision;
pub mod evidence;
pub mod metrics;
pub mod modes;
pub mod change;
pub mod probes;
pub mod quality;
pub mod repeat;
pub mod report;
pub mod runner;
pub mod snapshot;
pub mod sse;
pub mod gpu;
pub mod llmbench;
pub mod study;
pub mod check_study;
pub mod suite;
pub mod targets;
pub mod toolcheck;
pub mod verification;
#[cfg(test)]
pub(crate) mod testserver;
pub mod thinking;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::hardware::HardwareSummary;
use crate::profiles::Profile;
use metrics::{RequestMetrics, Stats};

pub const RESULT_SCHEMA: &str = "anvil-result/1";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ScenarioResult {
    pub id: String,
    pub description: String,
    pub concurrency: u32,
    pub prompt_tokens_target: u32,
    pub max_tokens: u32,
    pub requests: Vec<RequestMetrics>,
    pub ttft_s: Stats,
    pub prefill_tps: Stats,
    pub decode_tps: Stats,
    /// All output tokens of the scenario divided by its wall time (what concurrency buys).
    pub aggregate_tps: f64,
    pub errors: Vec<String>,
    /// Output tokens per request: the length every rate above was measured over.
    #[serde(default)]
    pub output_tokens: Stats,
    /// Prompt tokens per request as the server counted them (estimated from characters when it
    /// reports no usage; see each request's `token_source`).
    #[serde(default)]
    pub prompt_tokens: Stats,
    /// Total output tok/s of each round (the spread of `aggregate_tps`, one value per round).
    #[serde(default)]
    pub round_tps: Stats,
    /// Requests of a fixed-length scenario that ended under 80% of `max_tokens`: their speed is
    /// for a shorter run, so the scenario is not compared as a full-length one.
    #[serde(default)]
    pub ended_early: u32,
    /// `ignore_eos: true` was sent because the engine honours it, so the output length was fixed.
    #[serde(default)]
    pub ignore_eos: bool,
    /// How the prompts were sized: "tokenize" (the server counted them) or "estimate" (about 4
    /// characters per token). Empty in older results.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prompt_sizing: String,
    /// One unmeasured request of the same shape went first (long prompts only).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub warmed: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Validity {
    Valid,
    Noisy,
    Invalid,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BenchResult {
    pub schema: String,
    pub id: String,
    pub created_at: String,
    pub anvil_version: String,
    pub engine: EngineKind,
    pub engine_version: Option<String>,
    /// Loopback or LAN class only, never the address (`loopback:1234`).
    pub endpoint: String,
    pub model: String,
    pub suite: String,
    /// The thinking state sent with every request ("off", "on", "default").
    pub thinking: String,
    pub profile: Option<Profile>,
    pub hardware: Option<HardwareSummary>,
    pub scenarios: Vec<ScenarioResult>,
    pub validity: Validity,
    pub validity_notes: Vec<String>,
    /// The thinking state asked for (same as `thinking`; kept explicit next to the observed one).
    #[serde(default)]
    pub thinking_requested: String,
    /// What the responses showed, whatever was asked (see `bench::thinking`).
    #[serde(default)]
    pub thinking_observed: Option<thinking::ThinkingObserved>,
    /// Requested off, observed on: the engine forced thinking. Never compare as an engine race.
    #[serde(default)]
    pub thinking_forced: bool,
    /// "suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent", "tool-check", "code-check" or "imported".
    #[serde(default = "default_run_type")]
    pub run_type: String,
    /// ID of the local baseline for a repeat. The live target never goes in the link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_of: Option<String>,
    /// Shared by the results of one multi-part run (the two halves of a thinking pair).
    #[serde(default)]
    pub group: Option<String>,
    /// A free note (imported llmbench labels land here).
    #[serde(default)]
    pub label: Option<String>,
    /// "anvil" or "llmbench" (imported).
    #[serde(default)]
    pub source: Option<String>,
    /// GPU timeline sampled during the run (NVIDIA only).
    #[serde(default)]
    pub gpu: Option<gpu::GpuTimeline>,
    /// Quality check answers and accuracy (run type "quality").
    #[serde(default)]
    pub quality: Option<quality::QualityReport>,
    /// Multi-agent levels (run type "multi-agent").
    #[serde(default)]
    pub agents: Option<agents::MultiAgentReport>,
    /// Tool check tasks and verdict (run type "tool-check").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_check: Option<toolcheck::ToolCheckReport>,
    /// Code check tasks and score (run type "code-check").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_check: Option<codecheck::CodeCheckReport>,
    /// The engine's report at run start, with where each setting came from (engine, profile or
    /// unknown; see `bench::snapshot`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_state: Option<snapshot::EngineSnapshot>,
    /// The engine reported a setting that differs from the profile the run named: shown as
    /// "settings not verified". `settings_mismatch` says which.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub settings_not_verified: bool,
    /// Each setting that differed, profile against engine.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings_mismatch: Vec<snapshot::SettingMismatch>,
    /// Set when this result was shared with the community (and cleared when withdrawn).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared: Option<crate::share::ShareRecord>,
}

fn default_run_type() -> String {
    "suite".into()
}

impl BenchResult {
    /// The result without its bulk (per-request metrics, the GPU timeline, the engine snapshot),
    /// for lists: the headline numbers, validity, thinking state and profile stay.
    pub fn slim(mut self) -> BenchResult {
        for s in self.scenarios.iter_mut() {
            s.requests = Vec::new();
        }
        self.gpu = None;
        self.engine_state = None;
        self
    }
}

impl Default for BenchResult {
    fn default() -> Self {
        BenchResult {
            schema: RESULT_SCHEMA.into(),
            id: String::new(),
            created_at: String::new(),
            anvil_version: env!("CARGO_PKG_VERSION").into(),
            engine: EngineKind::OpenAiCompatible,
            engine_version: None,
            endpoint: String::new(),
            model: String::new(),
            suite: String::new(),
            thinking: "off".into(),
            profile: None,
            hardware: None,
            scenarios: Vec::new(),
            validity: Validity::Valid,
            validity_notes: Vec::new(),
            thinking_requested: "off".into(),
            thinking_observed: None,
            thinking_forced: false,
            run_type: default_run_type(),
            repeat_of: None,
            group: None,
            label: None,
            source: None,
            gpu: None,
            quality: None,
            agents: None,
            tool_check: None,
            code_check: None,
            engine_state: None,
            settings_not_verified: false,
            settings_mismatch: Vec::new(),
            shared: None,
        }
    }
}

impl BenchResult {
    /// The thinking state to compare by: observed when known, otherwise requested.
    pub fn effective_thinking(&self) -> String {
        thinking::effective(&self.thinking, self.thinking_observed.as_ref())
    }

    /// Recompute the observed thinking from every stored request and flag a forced state.
    pub fn observe_thinking(&mut self) {
        let obs = thinking::observe(
            self.scenarios
                .iter()
                .flat_map(|s| s.requests.iter())
                .map(|r| (r.thinking_signals.as_slice(), r.reasoning_tokens.unwrap_or(0), r.reasoning_chars)),
        );
        self.set_observed(obs);
    }

    /// Store an observation, flag forced thinking and add a note when it differs from the request.
    pub fn set_observed(&mut self, obs: thinking::ThinkingObserved) {
        if self.thinking_requested.is_empty() {
            self.thinking_requested = self.thinking.clone();
        }
        let obs = if obs.state == "unknown" { None } else { Some(obs) };
        self.thinking_forced = thinking::forced_by_engine(&self.thinking, obs.as_ref());
        if let Some(n) = thinking::mismatch_note(&self.thinking, obs.as_ref()) {
            if !self.validity_notes.contains(&n) {
                self.validity_notes.push(n);
            }
        }
        if self.thinking_forced && self.validity == Validity::Valid {
            self.validity = Validity::Noisy;
        }
        self.thinking_observed = obs;
        self.check_engine_state();
    }

    fn note(&mut self, n: String) {
        if !self.validity_notes.contains(&n) {
            self.validity_notes.push(n);
        }
    }

    /// Compare the engine's report with the profile the run named (thinking against what the
    /// responses showed) and warn where a scenario sent more requests at once than the server
    /// has slots. Runs at the end of [`BenchResult::set_observed`], so every run type gets it once
    /// the thinking state is known. Results without an engine snapshot are left alone.
    pub fn check_engine_state(&mut self) {
        let observed = self.thinking_observed.as_ref().map(|o| o.state.clone()).filter(|s| s != "unknown");
        let Some(state) = self.engine_state.as_mut() else { return };
        if observed.is_some() && !state.provenance.is_empty() {
            state.provenance.insert("thinking".into(), snapshot::Provenance::Engine);
            state.assumed.thinking = None;
        }
        let state = state.clone();
        if let Some(p) = self.profile.clone() {
            let m = snapshot::mismatches(&state, &p, observed.as_deref());
            self.settings_not_verified = !m.is_empty();
            if !m.is_empty() {
                self.note(format!(
                    "settings not verified: the engine does not run what profile {} says ({})",
                    p.name,
                    m.iter().map(|x| x.text()).collect::<Vec<_>>().join("; ")
                ));
            }
            self.settings_mismatch = m;
        }
        let slots = match (state.reported_parallel(), state.assumed.parallel) {
            (Some(n), _) => Some((n, "")),
            (None, Some(n)) => Some((n, " (slots from the profile, not verified)")),
            _ => None,
        };
        if let Some((n, from)) = slots {
            let queued: Vec<(String, u32)> = self.scenarios.iter().filter(|s| s.concurrency > n).map(|s| (s.id.clone(), s.concurrency)).collect();
            for (id, c) in queued {
                self.note(format!(
                    "{id} ran on {n} slot{}{from}: requests queued, so it measures {c} requests waiting their turn, not {c} at once",
                    if n == 1 { "" } else { "s" }
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use snapshot::{parse_llamacpp_props, with_provenance};

    fn profile(extra: &str) -> Profile {
        Profile::from_toml(&format!("name='fast'\nengine='llamacpp'\nmodel='/m/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf'\n{extra}")).unwrap()
    }

    fn scenario(id: &str, concurrency: u32) -> ScenarioResult {
        ScenarioResult { id: id.into(), concurrency, ..Default::default() }
    }

    fn result(props: serde_json::Value, p: Profile) -> BenchResult {
        BenchResult {
            engine: EngineKind::LlamaCpp,
            engine_state: Some(with_provenance(parse_llamacpp_props(&props), Some(&p))),
            profile: Some(p),
            scenarios: vec![scenario("chat", 1), scenario("parallel-4", 4)],
            ..Default::default()
        }
    }

    fn props(ctx: u64, slots: u32) -> serde_json::Value {
        serde_json::json!({"default_generation_settings": {"n_ctx": ctx}, "total_slots": slots, "model_path": "/m/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"})
    }

    #[test]
    fn settings_not_verified_when_the_engine_contradicts_the_profile() {
        let mut r = result(props(32768, 4), profile("context=32768\nparallel=4\n"));
        r.check_engine_state();
        assert!(!r.settings_not_verified && r.settings_mismatch.is_empty(), "{:?}", r.settings_mismatch);
        assert!(r.validity_notes.is_empty(), "{:?}", r.validity_notes);

        let mut r = result(props(8192, 1), profile("context=32768\nparallel=4\n"));
        r.check_engine_state();
        assert!(r.settings_not_verified);
        let names: Vec<&str> = r.settings_mismatch.iter().map(|m| m.setting.as_str()).collect();
        assert_eq!(names, ["context", "slots"]);
        assert!(r.validity_notes.iter().any(|n| n.starts_with("settings not verified: the engine does not run what profile fast says (") && n.contains("slots: profile 4, engine 1")), "{:?}", r.validity_notes);
        assert_eq!(r.validity, Validity::Valid, "a mark, not a verdict");
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["settings_not_verified"], true);
        assert_eq!(json["settings_mismatch"][1]["setting"], "slots");

        // Asked for thinking off, the responses showed it on: thinking differed too.
        let mut r = result(props(32768, 4), profile("context=32768\nparallel=4\nthinking='off'\n"));
        r.set_observed(thinking::ThinkingObserved { state: "on".into(), requests: 3, ..Default::default() });
        assert!(r.settings_mismatch.iter().any(|m| m.setting == "thinking"), "{:?}", r.settings_mismatch);
        assert_eq!(r.engine_state.as_ref().unwrap().provenance_of("thinking"), Some(snapshot::Provenance::Engine));
    }

    #[test]
    fn scenarios_with_more_requests_than_slots_are_called_queued() {
        let mut r = result(props(32768, 1), profile("context=32768\nparallel=1\n"));
        r.check_engine_state();
        assert!(r.validity_notes.iter().any(|n| n == "parallel-4 ran on 1 slot: requests queued, so it measures 4 requests waiting their turn, not 4 at once"), "{:?}", r.validity_notes);
        assert!(!r.validity_notes.iter().any(|n| n.starts_with("chat ")), "a single request never queues");

        // The engine did not say: the profile's count is used, and said to be unverified.
        let p = profile("context=32768\nparallel=2\n");
        let mut r = BenchResult { engine_state: Some(with_provenance(None, Some(&p))), profile: Some(p), scenarios: vec![scenario("parallel-4", 4)], ..Default::default() };
        r.check_engine_state();
        assert!(r.validity_notes.iter().any(|n| n.starts_with("parallel-4 ran on 2 slots (slots from the profile, not verified): requests queued")), "{:?}", r.validity_notes);
        assert!(!r.settings_not_verified, "nothing reported, so nothing contradicted");

        // Enough slots: no warning; checking twice adds nothing.
        let mut r = result(props(32768, 4), profile("context=32768\nparallel=4\n"));
        r.check_engine_state();
        r.check_engine_state();
        assert!(r.validity_notes.is_empty(), "{:?}", r.validity_notes);
    }

    #[test]
    fn result_files_from_0_5_0_still_read() {
        let old = serde_json::json!({
            "schema": "anvil-result/1", "id": "x", "created_at": "2026-11-28T17:54:30Z", "anvil_version": "0.5.0",
            "engine": "llamacpp", "engine_version": "b11541", "endpoint": "loopback:8080", "model": "m.gguf",
            "suite": "quick", "thinking": "off", "profile": null, "hardware": null, "validity": "valid", "validity_notes": [],
            "engine_state": {"source": "llamacpp-props", "context": 32768, "parallel": 2, "quant": "Q4_K_M"},
            "scenarios": [{"id": "chat", "description": "d", "concurrency": 1, "prompt_tokens_target": 64, "max_tokens": 256,
                "requests": [], "ttft_s": {"n": 3, "mean": 0.1, "median": 0.1, "min": 0.1, "max": 0.1, "stdev": 0.0, "cv": 0.0},
                "prefill_tps": {"n": 3, "mean": 900.0, "median": 900.0, "min": 900.0, "max": 900.0, "stdev": 0.0, "cv": 0.0},
                "decode_tps": {"n": 3, "mean": 200.0, "median": 200.0, "min": 200.0, "max": 200.0, "stdev": 0.0, "cv": 0.0},
                "aggregate_tps": 180.0, "errors": []}]
        });
        let r: BenchResult = serde_json::from_value(old).unwrap();
        assert!(!r.settings_not_verified && r.settings_mismatch.is_empty());
        let s = &r.scenarios[0];
        assert_eq!((s.ended_early, s.ignore_eos, s.output_tokens.n, s.prompt_sizing.as_str()), (0, false, 0, ""));
        let state = r.engine_state.as_ref().unwrap();
        assert_eq!((state.reported_context(), state.reported_parallel()), (Some(32768), Some(2)), "what it recorded as the engine's");
        assert_eq!(state.provenance_of("context"), None, "no provenance recorded, none invented");
        let back = serde_json::to_value(&r).unwrap();
        assert!(back.get("settings_not_verified").is_none());
    }
}
