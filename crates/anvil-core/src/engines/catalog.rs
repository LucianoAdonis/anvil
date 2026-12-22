//! The engine catalog shown as package cards: what each engine is, where it comes from, and
//! whether Anvil recommends it for this machine.

use serde::{Deserialize, Serialize};

use super::EngineKind;
use super::install::{GpuVendor, Os};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EngineInfo {
    pub kind: EngineKind,
    pub name: String,
    /// One line for the card.
    pub tagline: String,
    /// Two or three sentences for the details panel.
    pub description: String,
    pub website: String,
    pub license: String,
    /// Operating systems the engine supports.
    pub platforms: Vec<Os>,
    /// Two-letter monogram and colour for the card icon (Anvil draws its own icons rather than
    /// shipping other projects' logos).
    pub monogram: String,
    pub color: String,
    /// Things Anvil can do with it today.
    pub can_install: bool,
    pub can_launch: bool,
    /// Other names people use for it (nicknames, its command, the word its project uses).
    #[serde(default)]
    pub also_called: Vec<String>,
    /// For engines Anvil finds but does not start: how to get it answering.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect_note: Option<String>,
    /// Added from the project's docs and code but not yet checked against a real server in
    /// Anvil. The card says so, and Anvil never recommends it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub untested: bool,
}

pub fn catalog() -> Vec<EngineInfo> {
    let all = vec![Os::Windows, Os::Macos, Os::Linux];
    vec![
        EngineInfo {
            kind: EngineKind::LmStudio,
            name: "LM Studio".into(),
            tagline: "Desktop app and server with a model browser; grammar-constrained JSON.".into(),
            description: "Runs GGUF models through llama.cpp (and MLX on Apple Silicon). Its server holds JSON to a schema by grammar and gains from parallel slots, which makes it a good engine for agents and batch jobs.".into(),
            website: "https://lmstudio.ai".into(),
            license: "Proprietary (free to use)".into(),
            platforms: all.clone(),
            monogram: "LM".into(),
            color: "#4f46e5".into(),
            can_install: true,
            can_launch: true,
            also_called: terms(&["LM Studio server", "llmster", "lms"]),
            connect_note: None,
            untested: false,
        },
        EngineInfo {
            kind: EngineKind::LlamaCpp,
            name: "llama.cpp".into(),
            tagline: "The reference GGUF engine; Anvil installs the right build for your GPU.".into(),
            description: format!(
                "llama-server from the official llama.cpp releases: CUDA, Vulkan, Metal or CPU builds. {} Anvil downloads and updates it itself.",
                llama_flags_line()
            ),
            website: "https://github.com/ggml-org/llama.cpp".into(),
            license: "MIT".into(),
            platforms: all.clone(),
            monogram: "LC".into(),
            color: "#0f766e".into(),
            can_install: true,
            can_launch: true,
            also_called: terms(&["llama-server", "ggml"]),
            connect_note: None,
            untested: false,
        },
        EngineInfo {
            kind: EngineKind::Ollama,
            name: "Ollama".into(),
            tagline: "Simple model runner with its own library and a small API.".into(),
            description: "Pulls models by name and keeps them in its own store. Easiest to start with; GGUF files from the library are imported by copy.".into(),
            website: "https://ollama.com".into(),
            license: "MIT".into(),
            platforms: all.clone(),
            monogram: "OL".into(),
            color: "#334155".into(),
            can_install: true,
            can_launch: true,
            also_called: terms(&["model runner"]),
            connect_note: None,
            untested: false,
        },
        EngineInfo {
            kind: EngineKind::Strata,
            name: "Strata".into(),
            tagline: "Tuned engine with its own model packs and run configs.".into(),
            // Hardware and platforms from the Strata README and its 0.2.31 release assets
            // (Linux AppImage and install.sh), read 2026-12-15.
            description: "Serves models it has set up itself (run configs from `strata launch`). Fast single-request decode on NVIDIA, with builds for AMD Radeon RX 7000/9000 (HIP), Apple Silicon and, on Linux, Intel Arc, Strix Halo and DGX Spark; check JSON output yourself, since it does not constrain it to a schema.".into(),
            website: "https://github.com/Niko1221/Strata".into(),
            license: "See the project".into(),
            platforms: vec![Os::Windows, Os::Macos, Os::Linux],
            monogram: "ST".into(),
            color: "#b45309".into(),
            can_install: true,
            can_launch: true,
            also_called: terms(&["strata serve"]),
            connect_note: None,
            untested: false,
        },
    ]
    .into_iter()
    .chain(more_engines())
    .collect()
}

fn terms(t: &[&str]) -> Vec<String> {
    t.iter().map(|s| s.to_string()).collect()
}

#[allow(clippy::too_many_arguments)]
fn entry(
    kind: EngineKind,
    monogram: &str,
    color: &str,
    tagline: &str,
    description: &str,
    website: &str,
    license: &str,
    platforms: &[Os],
    can_install: bool,
    can_launch: bool,
    also_called: &[&str],
    connect_note: Option<&str>,
) -> EngineInfo {
    EngineInfo {
        kind,
        name: kind.display_name().into(),
        tagline: tagline.into(),
        description: description.into(),
        website: website.into(),
        license: license.into(),
        platforms: platforms.to_vec(),
        monogram: monogram.into(),
        color: color.into(),
        can_install,
        can_launch,
        also_called: terms(also_called),
        connect_note: connect_note.map(str::to_string),
        untested: false,
    }
}

/// The engines added after the first four. Licenses and platforms come from each project's
/// repository (LICENSE file and release assets) as of 2026-11-30.
fn more_engines() -> Vec<EngineInfo> {
    use EngineKind::*;
    use Os::*;
    let all = [Windows, Macos, Linux];
    vec![
        entry(KoboldCpp, "KC", "#9a3412", "One executable with llama.cpp inside, a chat UI and KoboldAI and OpenAI APIs.",
            "A single file, no install. Serves GGUF models with the KoboldAI API, an OpenAI-compatible API, an Anthropic-style /v1/messages and its own web UI. Anvil downloads the CUDA build for NVIDIA GPUs and the Vulkan/CPU build otherwise.",
            "https://github.com/LostRuins/koboldcpp", "AGPL-3.0", &all, true, true,
            &["Kobold", "koboldcpp.exe", "KoboldAI API"], None),
        entry(Llamafile, "LF", "#be185d", "llama.cpp's server in one portable executable from Mozilla.",
            "The same llama-server, packed as one file that runs on Windows, macOS and Linux. Anvil runs it in server mode with a GGUF file from your library, so every llama.cpp profile setting applies. It keeps port 8080.",
            "https://github.com/mozilla-ai/llamafile", "Apache-2.0", &all, true, true,
            &["Mozilla llamafile", "llama-server in one file"], None),
        entry(LlamaSwap, "LS", "#0e7490", "A proxy that starts the right llama-server for each request and swaps models.",
            "One OpenAI-compatible address in front of many models: it reads a YAML config of llama-server commands, starts the one a request names and stops the others. Anvil starts it with your config; the model settings live in that config.",
            "https://github.com/mostlygeek/llama-swap", "MIT", &all, true, true,
            &["model swapper", "router", "proxy"], None),
        entry(MlxLm, "MX", "#1f2937", "Apple's MLX models on Apple Silicon, served by mlx_lm.server.",
            "Runs MLX-format models (the mlx-community repositories on Hugging Face) in the Mac's unified memory. Anvil starts mlx_lm.server with a model id or folder; context comes from the model, since the server has no context flag.",
            "https://github.com/ml-explore/mlx-lm", "MIT", &[Macos], true, true,
            &["mlx_lm.server", "MLX"], None),
        entry(Vllm, "VL", "#1d4ed8", "High-throughput serving for many users on Linux GPUs.",
            "Batches many requests at once with paged attention; the usual choice for serving a team. Needs Linux with an NVIDIA or AMD GPU; on Windows, WSL2. Takes Hugging Face models (safetensors, AWQ, GPTQ, FP8) rather than GGUF first.",
            "https://github.com/vllm-project/vllm", "Apache-2.0", &[Linux], false, false,
            &["inference server", "serving engine", "vllm serve"],
            Some("Detect and connect: start `vllm serve <model>` yourself (Linux or WSL2); Anvil finds it on port 8000.")),
        entry(Sglang, "SG", "#7c3aed", "Fast serving runtime for large models on Linux GPUs.",
            "Serves many requests at once with prefix caching (RadixAttention). Documented for Linux with NVIDIA (CUDA 13) or AMD GPUs. Speaks the OpenAI API and an Anthropic-style /v1/messages.",
            "https://github.com/sgl-project/sglang", "Apache-2.0", &[Linux], false, false,
            &["SGLang Runtime", "SRT", "sglang serve"],
            Some("Detect and connect: start `sglang serve <model>` yourself on Linux; Anvil finds it on port 30000.")),
        entry(TabbyApi, "TA", "#a16207", "ExLlamaV3 server for EXL3 quantized models.",
            "An OpenAI-compatible server for ExLlamaV3 (EXL3) models with a quantized cache and tensor parallelism. NVIDIA on Windows and Linux, AMD on Linux. It creates an API key on first start; Anvil needs that key to list models.",
            "https://github.com/theroyallab/tabbyAPI", "AGPL-3.0", &[Windows, Linux], false, false,
            &["tabbyAPI", "ExLlamaV3 server"],
            Some("Detect and connect: run its start script; Anvil finds it on port 5000. Add the api_key from api_tokens.yml in Settings.")),
        entry(TextGen, "TG", "#15803d", "The oobabooga web UI; its API answers when started with --api.",
            "A web UI with several loaders (llama.cpp, ExLlamaV3, Transformers). Started with --api it serves an OpenAI-compatible API and /v1/messages on port 5000. The project is now called TextGen.",
            "https://github.com/oobabooga/textgen", "AGPL-3.0", &all, false, false,
            &["oobabooga", "ooba", "TextGen", "loader"],
            Some("Detect and connect: start it with --api; Anvil finds it on port 5000.")),
        entry(Jan, "JN", "#2563eb", "Open-source desktop chat app with a Local API Server.",
            "A ChatGPT-style app that runs models with llama.cpp (and MLX on Macs). Its Local API Server is off until you start it in Settings; then it answers on port 1337.",
            "https://jan.ai", "Apache-2.0 (per its README)", &all, true, false,
            &["Jan Local API Server", "jan serve"],
            Some("Detect and connect: in Jan, Settings, Local API Server, Start Server.")),
        entry(LocalAi, "LA", "#0369a1", "Many backends (llama.cpp, whisper, diffusers) behind one OpenAI-compatible API.",
            "A drop-in OpenAI API replacement that installs backends on demand: text, embeddings, speech and images. Native on Linux, Apple Silicon Macs and Windows (llama.cpp backend), or in Docker.",
            "https://localai.io", "MIT", &all, true, false,
            &["local-ai"],
            Some("Detect and connect: start `local-ai run --address 127.0.0.1:8080` (without --address it listens on every network interface); Anvil finds it on port 8080.")),
        entry(Lemonade, "LE", "#ca8a04", "AMD's local server for Radeon GPUs and Ryzen AI.",
            "Runs models through llama.cpp, ONNX Runtime GenAI and other recipes, tuned for AMD GPUs and NPUs. Installs as a service that starts with the system, on port 13305.",
            "https://github.com/lemonade-sdk/lemonade", "Apache-2.0", &all, true, false,
            &["Lemonade", "lemond", "Lemonade SDK"],
            Some("Detect and connect: it runs as a service after install; Anvil finds it on port 13305.")),
        entry(Gpt4All, "G4", "#059669", "Nomic's desktop chat app with an optional local API server.",
            "A desktop app for chatting with local models and your documents. Its API server is off by default; switch it on in Settings and it answers on port 4891. The last release was 3.10.0 (February 2025).",
            "https://github.com/nomic-ai/gpt4all", "MIT", &all, true, false,
            &["GPT4All API server"],
            Some("Detect and connect: Settings, Application, Advanced, Enable Local API Server.")),
        entry(Msty, "MS", "#6d28d9", "Desktop app whose Local AI service speaks Ollama's API.",
            "Msty Studio runs local models through its Local AI service, which serves Ollama's API (with OpenAI-compatible endpoints) on port 11964 by default. Anvil lists its models like Ollama's.",
            "https://msty.ai", "Proprietary (free to use)", &[Windows, Macos], false, false,
            &["Msty", "Msty Local AI"],
            Some("Detect and connect: start Msty Studio; Anvil finds its Local AI service on port 11964.")),
        // From the Basalt README and docs/platforms.md; detection and benchmarks checked against
        // Basalt 0.9.0 on an RTX 5090 (Windows 11, 2026-12-19). Install and launch are not in Anvil yet.
        entry(Basalt, "BA", "#44403c", "Fast server for NVIDIA RTX 50 (Blackwell) cards only; a Strata fork.",
            "Runs a curated set of models (Qwen4, Qwen3.8, DeepSeek-V4.1-Flash, Gemma 4 and others) from its own .basalt packs, with experts that do not fit in VRAM kept in system RAM, speculative drafting and up to 1M tokens of context. Speaks the OpenAI and Anthropic APIs. Needs an NVIDIA Blackwell GPU (RTX 50 series, DGX Spark) on Windows or Linux with an R580 or newer driver and CUDA 13's cuBLAS; no Mac, AMD or older NVIDIA cards. Anvil finds and benchmarks a running server; you install and start it yourself for now.",
            "https://github.com/jesdga95/basalt", "MIT", &[Windows, Linux], false, false,
            &["basalt serve", "basaltllm", ".basalt packs"],
            Some("Detect and connect: start `basalt serve --config basalt_config.json` yourself on an RTX 50 card; Anvil finds it on port 8080.")),
        // From the mistral.rs README and mistralrs-server-core handlers.rs, read 2026-12-15. Not
        // yet run against a real server in Anvil.
        EngineInfo {
            untested: true,
            ..entry(MistralRs, "MR", "#c2410c", "Rust engine for GGUF and safetensors models, with in-place quantization.",
                "Serves GGUF and Hugging Face safetensors models with in-situ quantization (ISQ), paged attention on CUDA and Metal, vision models and the OpenAI and Anthropic APIs. Its server listens on port 1234 by default, the same as LM Studio: run one of them on another port.",
                "https://github.com/EricLBuehler/mistral.rs", "MIT", &all, false, false,
                &["mistralrs serve", "mistralrs-server", "ISQ"],
                Some("Detect and connect: start `mistralrs serve` yourself (port 1234 by default, LM Studio's port too); Anvil finds it there."))
        },
        // From the docker/model-runner README, read 2026-12-15. Not yet run against a real
        // server in Anvil.
        EngineInfo {
            untested: true,
            ..entry(DockerModelRunner, "DM", "#0284c7", "Docker Desktop's model server: llama.cpp, vLLM or SGLang inside, one API.",
                "Pulls models from Docker Hub and Hugging Face as OCI artifacts and serves them with llama.cpp (or vLLM and SGLang) behind an OpenAI-compatible API under /engines/v1. Comes with Docker Desktop; `dmr serve` runs it on its own.",
                "https://github.com/docker/model-runner", "Apache-2.0", &all, false, false,
                &["DMR", "docker model", "dmr serve"],
                Some("Detect and connect: in Docker Desktop, Settings, AI, enable host-side TCP support (port 12434), or run `dmr serve`; Anvil looks for http://127.0.0.1:12434/engines."))
        },
        // From the Magnitude README and docs; detection, chat and a quick benchmark checked against
        // a real 0.3.48 server on a CPU-only Linux machine (2026-12-21), not yet on a GPU.
        entry(Magnitude, "MG", "#0369a1", "Runs models bigger than your memory by spreading them over GPU, RAM and SSD.",
            "Tunes its kernels to your chip when it adds a model, streams the experts of sparse models from RAM and SSD, and drafts with each model's own drafter. Runs GGUF models of the families it supports (Qwen 3.5 to 4, Gemma 4, DeepSeek V4.1, GLM 5.3 Flash, Mistral 5 and others) and speaks the OpenAI and Anthropic APIs. Apple Silicon, NVIDIA, AMD, Intel or CPU only.",
            "https://magnitude.dev", "Apache-2.0", &all, false, false,
            &["magnitude serve", "expert streaming", "SSD offload"],
            Some("Detect and connect: open the Magnitude app, or run `magnitude serve`; Anvil finds it on port 10100.")),
    ]
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Recommendation {
    pub kind: EngineKind,
    /// Higher is better; only the order matters.
    pub score: u32,
    /// One sentence the card shows under a "Recommended" badge.
    pub reason: String,
}

/// What llama.cpp takes from Anvil, with the real count: "Any llama-server flag can be passed as
/// a raw argument; N are built in.", N being the settings a profile's fields set
/// (`profiles::llama_server_builtin_flags`).
pub fn llama_flags_line() -> String {
    format!("Any llama-server flag can be passed as a raw argument; {} are built in.", crate::profiles::llama_server_builtin_flags())
}

/// Rank engines for a machine. Engines that do not support `os` are left out. Rules (score):
/// - Nvidia GPU: llama.cpp 90 "Official CUDA build for your NVIDIA GPU. Any llama-server flag can be
///   passed as a raw argument; N are built in." (N from [`llama_flags_line`]),
///   LM Studio 85 "Easiest start on NVIDIA, with a model browser and JSON-safe output.",
///   Strata 60 "Fast single-request decode on NVIDIA for the models it supports.",
///   Ollama 50 "Simplest setup; fewer tuning options.".
/// - Apple GPU (or `os` is Macos): LM Studio 90 "Runs MLX models, the fastest path on Apple Silicon.",
///   llama.cpp 80 "Metal build; precise control over context and offload.",
///   Ollama 70 "Simplest setup on a Mac.", Strata 40 "Check that your model is supported on macOS.".
/// - Amd or Intel GPU: llama.cpp 90 "Vulkan build runs on AMD and Intel GPUs.",
///   LM Studio 80 "Vulkan runtime with a model browser.", Ollama 50 "Simplest setup; GPU support varies by card.",
///   Strata 20 "Built for NVIDIA GPUs.".
/// - No GPU: Ollama 80 "Simplest setup for CPU-only machines.", llama.cpp 75 "CPU build; set threads and context yourself.",
///   LM Studio 70 "Works on CPU; expect slow replies with larger models.", Strata 10 "Needs a supported GPU.".
///
/// Sorted by score, highest first.
pub fn recommend(os: Os, gpu: GpuVendor) -> Vec<Recommendation> {
    let mut candidates = vec![];

    for info in catalog() {
        if !info.platforms.contains(&os) {
            continue;
        }

        let (score, reason) = match os {
            Os::Macos => {
                // Apple GPU rules apply to macOS regardless of detected vendor.
                match info.kind {
                    EngineKind::LmStudio => (90, "Runs MLX models, the fastest path on Apple Silicon.".into()),
                    EngineKind::LlamaCpp => (80, "Metal build; precise control over context and offload.".into()),
                    EngineKind::Ollama => (70, "Simplest setup on a Mac.".into()),
                    EngineKind::Strata => (40, "Check that your model is supported on macOS.".into()),
                    EngineKind::MlxLm => (85, "Apple's own MLX engine; serves MLX models on Apple Silicon.".into()),
                    _ => continue,
                }
            }
            Os::Windows | Os::Linux => match gpu {
                GpuVendor::Nvidia => match info.kind {
                    EngineKind::LlamaCpp => (90, format!("Official CUDA build for your NVIDIA GPU. {}", llama_flags_line())),
                    EngineKind::LmStudio => (85, "Easiest start on NVIDIA, with a model browser and JSON-safe output.".into()),
                    EngineKind::Strata => (60, "Fast single-request decode on NVIDIA for the models it supports.".into()),
                    EngineKind::Ollama => (50, "Simplest setup; fewer tuning options.".into()),
                    _ => continue,
                },
                GpuVendor::Amd | GpuVendor::Intel => match info.kind {
                    EngineKind::LlamaCpp => (90, "Vulkan build runs on AMD and Intel GPUs.".into()),
                    EngineKind::LmStudio => (80, "Vulkan runtime with a model browser.".into()),
                    EngineKind::Ollama => (50, "Simplest setup; GPU support varies by card.".into()),
                    EngineKind::Strata => (20, "HIP build for Radeon RX 7000/9000 and Strix Halo; check that your model is supported.".into()),
                    // Below LM Studio until Anvil can pull, load and unload in it (08-9).
                    EngineKind::Lemonade => (75, "AMD's own local server, built for Radeon GPUs and Ryzen AI. Anvil connects to it; models are managed in Lemonade.".into()),
                    _ => continue,
                },
                GpuVendor::None => match info.kind {
                    EngineKind::Ollama => (80, "Simplest setup for CPU-only machines.".into()),
                    EngineKind::LlamaCpp => (75, "CPU build; set threads and context yourself.".into()),
                    EngineKind::LmStudio => (70, "Works on CPU; expect slow replies with larger models.".into()),
                    EngineKind::Strata => (10, "Needs a supported GPU.".into()),
                    _ => continue,
                },
                GpuVendor::Apple => {
                    // Apple GPU on Windows/Linux falls back to Apple rules.
                    match info.kind {
                        EngineKind::LmStudio => (90, "Runs MLX models, the fastest path on Apple Silicon.".into()),
                        EngineKind::LlamaCpp => (80, "Metal build; precise control over context and offload.".into()),
                        EngineKind::Ollama => (70, "Simplest setup on a Mac.".into()),
                        EngineKind::Strata => (40, "Check that your model is supported on macOS.".into()),
                        _ => continue,
                    }
                }
            },
        };

        candidates.push(Recommendation { kind: info.kind, score, reason });
    }

    // Stable sort by descending score.
    candidates.sort_by(|a, b| b.score.cmp(&a.score));
    
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_each_engine_once_with_https_sites() {
        let c = catalog();
        let mut kinds: Vec<_> = c.iter().map(|e| e.kind).collect();
        kinds.sort();
        kinds.dedup();
        assert_eq!(kinds.len(), c.len(), "each engine once");
        assert_eq!(c.len(), EngineKind::ALL.len() - 1, "every kind but the generic OpenAI server");
        for e in &c {
            assert_eq!(e.name, e.kind.display_name());
            assert!(!e.also_called.is_empty(), "{:?} has also-called terms", e.kind);
            assert_eq!(e.connect_note.is_some(), !e.can_launch, "{:?}", e.kind);
            for text in [&e.tagline, &e.description] {
                assert!(!text.contains('\u{2014}'), "no em dashes");
            }
            assert!(e.website.starts_with("https://"));
            assert_eq!(e.monogram.len(), 2);
            assert!(e.color.starts_with('#') && e.color.len() == 7);
        }
    }

    #[test]
    fn nvidia_windows() {
        let r = recommend(Os::Windows, GpuVendor::Nvidia);
        let order: Vec<_> = r.iter().map(|x| x.kind).collect();
        assert_eq!(order, vec![EngineKind::LlamaCpp, EngineKind::LmStudio, EngineKind::Strata, EngineKind::Ollama]);
        assert!(r[0].reason.contains("CUDA"));
        assert_eq!(r[0].score, 90);
    }

    #[test]
    fn apple_silicon() {
        let r = recommend(Os::Macos, GpuVendor::Apple);
        assert_eq!(r[0].kind, EngineKind::LmStudio);
        assert!(r[0].reason.contains("MLX"));
        assert_eq!(r.last().unwrap().kind, EngineKind::Strata);
        let mac_no_gpu_info = recommend(Os::Macos, GpuVendor::None);
        assert_eq!(mac_no_gpu_info[0].kind, EngineKind::LmStudio, "macOS uses the Apple rules");
    }

    #[test]
    fn amd_and_cpu_only() {
        let r = recommend(Os::Windows, GpuVendor::Amd);
        assert_eq!(r[0].kind, EngineKind::LlamaCpp);
        assert!(r[0].reason.contains("Vulkan"));
        let r = recommend(Os::Windows, GpuVendor::None);
        assert_eq!(r[0].kind, EngineKind::Ollama);
        assert_eq!(r.last().unwrap().kind, EngineKind::Strata);
    }

    #[test]
    fn mac_and_amd_extras() {
        let r = recommend(Os::Macos, GpuVendor::Apple);
        assert_eq!(r[1].kind, EngineKind::MlxLm);
        let r = recommend(Os::Linux, GpuVendor::Amd);
        assert_eq!(r[2].kind, EngineKind::Lemonade, "below LM Studio until Anvil manages its models");
        assert!(recommend(Os::Windows, GpuVendor::Nvidia).iter().all(|x| x.kind != EngineKind::Lemonade));
    }

    #[test]
    fn linux_leaves_out_engines_without_linux_builds() {
        let r = recommend(Os::Linux, GpuVendor::Nvidia);
        assert!(r.iter().any(|x| x.kind == EngineKind::Strata), "Strata ships a Linux build");
        assert_eq!(r.len(), 4);
        let r = recommend(Os::Linux, GpuVendor::Amd);
        assert!(r.iter().find(|x| x.kind == EngineKind::Strata).unwrap().reason.contains("HIP"));
    }
}
