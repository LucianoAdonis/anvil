//! Local LLM engines: what kinds exist, how to find them, and what they report.

pub mod builds;
pub mod detect;
pub mod install;
pub mod catalog;
pub mod probe;
pub mod runstate;
pub mod strata;
pub mod versions;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum EngineKind {
    Strata,
    #[serde(rename = "lmstudio")]
    LmStudio,
    #[serde(rename = "llamacpp")]
    LlamaCpp,
    Ollama,
    /// Answers the OpenAI API but did not identify itself.
    #[serde(rename = "openai")]
    OpenAiCompatible,
}

impl EngineKind {
    pub fn display_name(self) -> &'static str {
        match self {
            EngineKind::Strata => "Strata",
            EngineKind::LmStudio => "LM Studio",
            EngineKind::LlamaCpp => "llama.cpp",
            EngineKind::Ollama => "Ollama",
            EngineKind::OpenAiCompatible => "OpenAI-compatible server",
        }
    }

    /// Ports each engine uses out of the box. LM Studio's server defaults to 1234;
    /// llama-swap and Strata both use 8080.
    pub fn default_ports(self) -> &'static [u16] {
        match self {
            EngineKind::Strata => &[8080],
            EngineKind::LmStudio => &[1234, 1235],
            EngineKind::LlamaCpp => &[8080, 8081, 9931],
            EngineKind::Ollama => &[11434],
            EngineKind::OpenAiCompatible => &[],
        }
    }
}

/// A model an engine lists.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineModel {
    pub id: String,
    pub loaded: bool,
    /// Context the model is loaded with, or its maximum when not loaded.
    pub context_length: Option<u64>,
    pub quantization: Option<String>,
    /// True for embedding and rerank models (never offered for chat benchmarks).
    pub embedding: bool,
}

/// What a probe of one base URL found.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EngineStatus {
    pub kind: EngineKind,
    /// e.g. `http://127.0.0.1:1234`, without `/v1`.
    pub base_url: String,
    pub running: bool,
    pub version: Option<String>,
    pub models: Vec<EngineModel>,
    /// Set when the server answered but needs something (for example an API key).
    pub note: Option<String>,
}
