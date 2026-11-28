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
        },
        EngineInfo {
            kind: EngineKind::LlamaCpp,
            name: "llama.cpp".into(),
            tagline: "The reference GGUF engine; Anvil installs the right build for your GPU.".into(),
            description: "llama-server from the official llama.cpp releases: CUDA, Vulkan, Metal or CPU builds. Every setting is a flag, so profiles map onto it exactly. Anvil downloads and updates it itself.".into(),
            website: "https://github.com/ggml-org/llama.cpp".into(),
            license: "MIT".into(),
            platforms: all.clone(),
            monogram: "LC".into(),
            color: "#0f766e".into(),
            can_install: true,
            can_launch: true,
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
        },
        EngineInfo {
            kind: EngineKind::Strata,
            name: "Strata".into(),
            tagline: "Tuned engine with its own model packs and run configs.".into(),
            description: "Serves models it has set up itself (run configs from `strata launch`). Fast single-request decode on NVIDIA; check JSON output yourself, since it does not constrain it to a schema.".into(),
            website: "https://github.com/Niko1221/Strata".into(),
            license: "See the project".into(),
            platforms: vec![Os::Windows, Os::Macos],
            monogram: "ST".into(),
            color: "#b45309".into(),
            can_install: false,
            can_launch: true,
        },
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

/// Rank engines for a machine. Engines that do not support `os` are left out. Rules (score):
/// - Nvidia GPU: llama.cpp 90 "Official CUDA build for your NVIDIA GPU; every setting is exposed.",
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
                    _ => continue,
                }
            }
            Os::Windows | Os::Linux => match gpu {
                GpuVendor::Nvidia => match info.kind {
                    EngineKind::LlamaCpp => (90, "Official CUDA build for your NVIDIA GPU; every setting is exposed.".into()),
                    EngineKind::LmStudio => (85, "Easiest start on NVIDIA, with a model browser and JSON-safe output.".into()),
                    EngineKind::Strata => (60, "Fast single-request decode on NVIDIA for the models it supports.".into()),
                    EngineKind::Ollama => (50, "Simplest setup; fewer tuning options.".into()),
                    _ => continue,
                },
                GpuVendor::Amd | GpuVendor::Intel => match info.kind {
                    EngineKind::LlamaCpp => (90, "Vulkan build runs on AMD and Intel GPUs.".into()),
                    EngineKind::LmStudio => (80, "Vulkan runtime with a model browser.".into()),
                    EngineKind::Ollama => (50, "Simplest setup; GPU support varies by card.".into()),
                    EngineKind::Strata => (20, "Built for NVIDIA GPUs.".into()),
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
        assert_eq!(kinds.len(), 4);
        for e in &c {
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
    fn linux_leaves_out_engines_without_linux_builds() {
        let r = recommend(Os::Linux, GpuVendor::Nvidia);
        assert!(r.iter().all(|x| x.kind != EngineKind::Strata));
        assert_eq!(r.len(), 3);
    }
}
