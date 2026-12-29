//! Local LLM engines: what kinds exist, how to find them, and what they report.

pub mod builds;
pub mod detect;
pub mod identify;
pub mod install;
pub mod catalog;
pub mod effective;
pub mod flags;
pub mod kept;
pub mod launch;
pub mod release_install;
pub mod probe;
pub mod presence;
pub mod model_ops;
pub mod router;
pub mod leftovers;
pub mod output;
pub mod runstate;
pub mod start_guard;
pub mod magnitude;
pub mod mlx;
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
    /// KoboldCpp (LostRuins/koboldcpp): one executable, llama.cpp inside, KoboldAI and OpenAI APIs.
    KoboldCpp,
    /// llamafile (mozilla-ai/llamafile): llama.cpp's server in one portable executable.
    Llamafile,
    /// llama-swap (mostlygeek/llama-swap): a proxy that starts and swaps llama-server processes.
    LlamaSwap,
    /// vLLM (vllm-project/vllm): high-throughput serving on Linux GPUs.
    Vllm,
    /// SGLang (sgl-project/sglang): high-throughput serving on Linux GPUs.
    Sglang,
    /// TabbyAPI (theroyallab/tabbyAPI): ExLlamaV3 server.
    TabbyApi,
    /// text-generation-webui (oobabooga, now "TextGen"), with its API switched on.
    TextGen,
    /// Jan (janhq/jan): desktop app with a Local API Server.
    Jan,
    /// LocalAI (mudler/LocalAI): many backends behind one OpenAI-compatible API.
    LocalAi,
    /// GPT4All (nomic-ai/gpt4all): desktop app with an optional local API server.
    Gpt4All,
    /// Msty Studio: desktop app whose Local AI service speaks Ollama's API.
    Msty,
    /// Lemonade Server (lemonade-sdk/lemonade): AMD's local server.
    Lemonade,
    /// MLX-LM (ml-explore/mlx-lm): `mlx_lm.server` on Apple Silicon.
    MlxLm,
    /// Basalt (jesdga95/basalt): a Strata fork for NVIDIA Blackwell GPUs only (RTX 50, DGX
    /// Spark). Detect and connect, checked with Basalt 0.9.0 on an RTX 5090.
    Basalt,
    /// mistral.rs (EricLBuehler/mistral.rs): Rust engine for GGUF and safetensors, `mistralrs
    /// serve`, on LM Studio's port 1234 by default. Detect and connect.
    #[serde(rename = "mistralrs")]
    MistralRs,
    /// Docker Model Runner (docker/model-runner): Docker Desktop's model server (llama.cpp, vLLM
    /// or SGLang inside), OpenAI API under `/engines/v1` on port 12434. Detect and connect.
    #[serde(rename = "dmr")]
    DockerModelRunner,
    /// Magnitude (magnitudedev/magnitude): tunes kernels per chip and streams experts from RAM and
    /// SSD. API under `/inference` on port 10100 (see `magnitude.rs`). Detect and connect.
    Magnitude,
}

impl EngineKind {
    pub fn display_name(self) -> &'static str {
        match self {
            EngineKind::Strata => "Strata",
            EngineKind::LmStudio => "LM Studio",
            EngineKind::LlamaCpp => "llama.cpp",
            EngineKind::Ollama => "Ollama",
            EngineKind::OpenAiCompatible => "OpenAI-compatible server",
            EngineKind::KoboldCpp => "KoboldCpp",
            EngineKind::Llamafile => "llamafile",
            EngineKind::LlamaSwap => "llama-swap",
            EngineKind::Vllm => "vLLM",
            EngineKind::Sglang => "SGLang",
            EngineKind::TabbyApi => "TabbyAPI",
            EngineKind::TextGen => "text-generation-webui",
            EngineKind::Jan => "Jan",
            EngineKind::LocalAi => "LocalAI",
            EngineKind::Gpt4All => "GPT4All",
            EngineKind::Msty => "Msty Studio",
            EngineKind::Lemonade => "Lemonade Server",
            EngineKind::MlxLm => "MLX-LM",
            EngineKind::Basalt => "Basalt",
            EngineKind::MistralRs => "mistral.rs",
            EngineKind::DockerModelRunner => "Docker Model Runner",
            EngineKind::Magnitude => "Magnitude",
        }
    }

    /// Every kind, in catalog order (the four first-class engines first).
    pub const ALL: [EngineKind; 22] = [
        EngineKind::LmStudio,
        EngineKind::LlamaCpp,
        EngineKind::Ollama,
        EngineKind::Strata,
        EngineKind::KoboldCpp,
        EngineKind::Llamafile,
        EngineKind::LlamaSwap,
        EngineKind::MlxLm,
        EngineKind::Vllm,
        EngineKind::Sglang,
        EngineKind::TabbyApi,
        EngineKind::TextGen,
        EngineKind::Jan,
        EngineKind::LocalAi,
        EngineKind::Lemonade,
        EngineKind::Gpt4All,
        EngineKind::Msty,
        EngineKind::Basalt,
        EngineKind::MistralRs,
        EngineKind::DockerModelRunner,
        EngineKind::Magnitude,
        EngineKind::OpenAiCompatible,
    ];

    /// Ports each engine uses out of the box. LM Studio's server defaults to 1234;
    /// llama-swap and Strata both use 8080. llama-server moved from 8080 to 9931 in October 2026
    /// (llama.cpp #30159); llamafile keeps 8080 on purpose. Sources are in `identify.rs`.
    pub fn default_ports(self) -> &'static [u16] {
        match self {
            EngineKind::Strata => &[8080],
            EngineKind::LmStudio => &[1234, 1235],
            EngineKind::LlamaCpp => &[8080, 8081, 9931],
            EngineKind::Ollama => &[11434],
            EngineKind::OpenAiCompatible => &[],
            EngineKind::KoboldCpp => &[5001],
            EngineKind::Llamafile => &[8080],
            EngineKind::LlamaSwap => &[8080],
            EngineKind::Vllm => &[8000],
            EngineKind::Sglang => &[30000],
            EngineKind::TabbyApi => &[5000],
            EngineKind::TextGen => &[5000],
            EngineKind::Jan => &[1337, 6767],
            EngineKind::LocalAi => &[8080],
            EngineKind::Gpt4All => &[4891],
            EngineKind::Msty => &[11964],
            EngineKind::Lemonade => &[13305],
            // mlx_lm.server defaults to 8080; Anvil starts it on 8090 (`mlx::DEFAULT_PORT`) so it
            // does not collide with llamafile, llama-swap, Strata or LocalAI. 8080 stays for
            // servers started by hand.
            EngineKind::MlxLm => &[mlx::DEFAULT_PORT, 8080],
            // `server.port` in basalt_config.json; 8080 in its README and container image.
            EngineKind::Basalt => &[8080],
            // `mistralrs serve` defaults to 1234 (its README: "open http://localhost:1234/ui").
            EngineKind::MistralRs => &[1234],
            // `dmr serve` and Docker Desktop's TCP host access: 12434, with the API under
            // /engines, so the sweep probes http://127.0.0.1:12434/engines instead of the port.
            EngineKind::DockerModelRunner => &[],
            // The API is under /inference there; `magnitude::api_base` adds it.
            EngineKind::Magnitude => &[magnitude::PORT],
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
    /// Served from someone else's servers (Ollama cloud models, Jan's remote providers): never
    /// benchmarked or shared as this PC's speed.
    #[serde(default)]
    pub remote: bool,
    /// What a server with per-model status reports (the llama.cpp router, llama-swap,
    /// KoboldCpp): `loaded`, `loading`, `unloaded`, `sleeping`, ..., or `failed` when its child
    /// exited with an error. `None` when the server reports no status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// The exit code of a `failed` model's child.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
}

/// Call `f` with each line of `r`, decoding bytes that are not UTF-8 as U+FFFD. An engine's log
/// can hold raw token bytes (llama.cpp at `-lv 4`) or a cut emoji: `BufRead::lines` stops at the
/// first such line, which silences the console and leaves the child blocked on a full pipe.
pub fn for_each_line_lossy<R: std::io::BufRead>(mut r: R, mut f: impl FnMut(String)) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                while matches!(buf.last(), Some(b'\n' | b'\r')) {
                    buf.pop();
                }
                f(String::from_utf8_lossy(&buf).into_owned());
            }
        }
    }
}

/// A model tag that names a hosted model: Ollama cloud tags end in `-cloud` or `:cloud`
/// (`gpt-oss:120b-cloud`, `qwen3-coder:480b-cloud`).
pub fn is_cloud_tag(id: &str) -> bool {
    let id = id.trim().to_ascii_lowercase();
    id.ends_with("-cloud") || id.ends_with(":cloud")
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

#[cfg(test)]
mod line_tests {
    #[test]
    fn engine_log_lines_survive_bytes_that_are_not_utf8() {
        let raw: &[u8] = b"load ok\r\ntoken \xF0\x9F\x98 cut\nafter\nlast";
        let mut lines = vec![];
        super::for_each_line_lossy(raw, |l| lines.push(l));
        assert_eq!(lines, vec!["load ok", "token \u{FFFD} cut", "after", "last"]);
    }

    #[test]
    fn cloud_tags() {
        assert!(super::is_cloud_tag("gpt-oss:120b-cloud"));
        assert!(super::is_cloud_tag("Qwen3-Coder:CLOUD"));
        assert!(!super::is_cloud_tag("qwen3:8b"));
        assert!(!super::is_cloud_tag("cloudy-model:7b"));
    }
}
