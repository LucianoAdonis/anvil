//! Standardized benchmarks against any OpenAI-compatible endpoint.
//!
//! A run is: one engine + one model + fixed settings (profile overrides, thinking state) + one
//! suite. Every request is streamed so time to first token, prefill and decode speed come from the
//! client clock; engine-reported timings (llama.cpp `timings`) are kept next to them when present.

pub mod metrics;
pub mod report;
pub mod runner;
pub mod sse;
pub mod suite;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::hardware::HardwareSummary;
use crate::profiles::Profile;
use metrics::{RequestMetrics, Stats};

pub const RESULT_SCHEMA: &str = "anvil-result/1";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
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
}
