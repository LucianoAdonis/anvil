//! Standardized benchmarks against any OpenAI-compatible endpoint.
//!
//! A run is: one engine + one model + fixed settings (profile overrides, thinking state) + one
//! suite. Every request is streamed so time to first token, prefill and decode speed come from the
//! client clock; engine-reported timings (llama.cpp `timings`) are kept next to them when present.

pub mod agents;
pub mod metrics;
pub mod modes;
pub mod probes;
pub mod quality;
pub mod report;
pub mod runner;
pub mod snapshot;
pub mod sse;
pub mod gpu;
pub mod llmbench;
pub mod suite;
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
    /// "suite", "thinking-pair", "parallel-sweep", "quality", "multi-agent" or "imported".
    #[serde(default = "default_run_type")]
    pub run_type: String,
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
    /// Quant, loaded context, KV type and slots as the engine reported them at run start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_state: Option<snapshot::EngineSnapshot>,
}

fn default_run_type() -> String {
    "suite".into()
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
            group: None,
            label: None,
            source: None,
            gpu: None,
            quality: None,
            agents: None,
            engine_state: None,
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
    }
}
