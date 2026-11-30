//! Profile fields mapped onto the launch arguments of the engines Anvil can start as one local
//! executable: KoboldCpp, llamafile, MLX-LM and llama-swap. (llama.cpp, LM Studio, Ollama and
//! Strata keep their own mappings in `profiles.rs` and `strata.rs`.)
//!
//! Every mapping returns the arguments it built, the profile's `[extra]` table as an explicit
//! extra-args list (passed through verbatim, after the mapped ones), and the fields this engine
//! has no flag for, so the console can say what was not applied instead of dropping it silently.
//! `thinking` and `temperature` are request settings (`Profile::request_overrides`) for every
//! engine, so they never appear here.
//!
//! Flags were checked against each project's source on 2026-11-30:
//! - KoboldCpp 1.125.1, koboldcpp.py argparse: `--model`, `--host`, `--port`, `--contextsize`
//!   (256 to 524288), `--gpulayers` (default -1, autofit), `--parallelrequests` (up to 32),
//!   `--noflashattention` (flash attention is on by default), `--quantkv` (f16, bf16, q8_0,
//!   q5_1, q4_0), `--skiplauncher` (no GUI launcher).
//! - llamafile 0.10.6, docs/cli_arguments.md: llama-server's flags plus `--server`; GPU offload
//!   is opt-in with `-ngl 999` (docs/support.md).
//! - MLX-LM 0.32.2, mlx_lm/server.py: `--model`, `--host`, `--port`, `--decode-concurrency`,
//!   `--kv-bits`. It has no context or GPU layer flag.
//! - llama-swap v278, llama-swap.go: `-config`, `-listen`. Model settings live in its YAML.

use serde::{Deserialize, Serialize};

use super::EngineKind;
use crate::profiles::{GpuLayers, Profile};
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct LaunchArgs {
    /// Arguments built from the profile's fields.
    pub args: Vec<String>,
    /// The profile's `[extra]` table and then its raw `args`, passed through as given.
    pub extra_args: Vec<String>,
    /// Fields set in the profile that this engine has no flag for, with where to set them.
    pub not_applied: Vec<String>,
}

impl LaunchArgs {
    /// Everything after the program name: mapped arguments, then the extra ones.
    pub fn command_line(&self) -> Vec<String> {
        self.args.iter().chain(self.extra_args.iter()).cloned().collect()
    }
}

/// The port an engine listens on when the profile names none.
pub fn default_port(kind: EngineKind) -> u16 {
    kind.default_ports().first().copied().unwrap_or(8080)
}

/// KV cache types KoboldCpp's `--quantkv` accepts.
pub const KOBOLD_KV: &[&str] = &["f16", "bf16", "q8_0", "q5_1", "q4_0"];

/// Launch arguments for `kind` serving `model` (a GGUF path for KoboldCpp and llamafile, a
/// Hugging Face id or folder for MLX-LM, the YAML config for llama-swap). `Err(Invalid)` for
/// an engine Anvil does not launch this way, or a profile that fails `Profile::validate`.
pub fn launch_args(kind: EngineKind, p: &Profile, model: &str) -> Result<LaunchArgs> {
    let problems = p.validate();
    if !problems.is_empty() {
        return Err(Error::Invalid(problems.join("; ")));
    }
    if model.trim().is_empty() {
        return Err(Error::Invalid(format!("{} needs a model to serve", kind.display_name())));
    }
    let port = p.port.unwrap_or_else(|| default_port(kind)).to_string();
    let s = |v: &str| v.to_string();
    // `[extra]` first, then the profile's raw arguments, both verbatim.
    let mut out = LaunchArgs { extra_args: p.extra_args().into_iter().chain(p.args.iter().cloned()).collect(), ..Default::default() };
    match kind {
        EngineKind::KoboldCpp => {
            let ctx = p.total_context();
            out.args = vec![s("--model"), s(model), s("--host"), s("127.0.0.1"), s("--port"), port, s("--skiplauncher")];
            out.args.extend([s("--contextsize"), ctx.clamp(256, 524_288).to_string()]);
            if ctx > 524_288 {
                out.not_applied.push(format!("context {ctx} (KoboldCpp allows at most 524288 in total; 524288 used)"));
            }
            match p.gpu_layers {
                // KoboldCpp's default (-1) fits as many layers as the GPU holds.
                GpuLayers::Max => {}
                GpuLayers::Off => out.args.extend([s("--gpulayers"), s("0")]),
                GpuLayers::Count(n) => out.args.extend([s("--gpulayers"), n.to_string()]),
            }
            if p.parallel > 1 {
                out.args.extend([s("--parallelrequests"), p.parallel.min(32).to_string()]);
                if p.parallel > 32 {
                    out.not_applied.push(format!("parallel {} (KoboldCpp allows at most 32; 32 used)", p.parallel));
                }
            }
            if p.flash_attention == Some(false) {
                out.args.push(s("--noflashattention"));
            }
            if let Some(kv) = &p.kv_cache {
                let kv = kv.to_ascii_lowercase();
                if KOBOLD_KV.contains(&kv.as_str()) {
                    out.args.extend([s("--quantkv"), kv]);
                } else {
                    out.not_applied.push(format!("kv_cache {kv} (KoboldCpp takes f16, bf16, q8_0, q5_1 or q4_0)"));
                }
            }
        }
        EngineKind::Llamafile => {
            let mut a = vec![s("--server")];
            let mut base = p.clone();
            base.extra.clear();
            let mut llama = base.llama_server_args(model);
            // llamafile documents `-ngl 999` for full offload.
            if let Some(i) = llama.iter().position(|x| x == "-ngl") {
                if llama.get(i + 1).map(String::as_str) == Some("all") {
                    llama[i + 1] = s("999");
                }
            }
            // llama_server_args defaults the port to 8080, which is llamafile's default too.
            a.append(&mut llama);
            out.args = a;
        }
        EngineKind::MlxLm => {
            out.args = vec![s("--model"), s(model), s("--host"), s("127.0.0.1"), s("--port"), port];
            if p.parallel > 1 {
                out.args.extend([s("--decode-concurrency"), p.parallel.to_string()]);
            }
            out.not_applied.push(format!("context {} (MLX-LM has no context flag; it uses the model's own)", p.context));
            if p.gpu_layers != GpuLayers::Max {
                out.not_applied.push(s("gpu_layers (MLX-LM always runs on the unified GPU)"));
            }
            if p.flash_attention.is_some() {
                out.not_applied.push(s("flash_attention (MLX-LM has no switch for it)"));
            }
            if let Some(kv) = &p.kv_cache {
                match kv.to_ascii_lowercase().as_str() {
                    "q8_0" => out.args.extend([s("--kv-bits"), s("8")]),
                    "q5_0" | "q5_1" => out.args.extend([s("--kv-bits"), s("5")]),
                    "q4_0" | "q4_1" | "iq4_nl" => out.args.extend([s("--kv-bits"), s("4")]),
                    "f16" | "bf16" | "f32" => {}
                    other => out.not_applied.push(format!("kv_cache {other} (MLX-LM quantizes the cache to 4, 5 or 8 bits)")),
                }
                if out.args.iter().any(|a| a == "--kv-bits") && p.parallel > 1 {
                    out.not_applied.push(s("parallel batching (MLX-LM turns batching off when the KV cache is quantized)"));
                }
            }
        }
        EngineKind::LlamaSwap => {
            out.args = vec![s("-config"), s(model), s("-listen"), format!("127.0.0.1:{port}")];
            let where_ = "set it in the model's cmd in the llama-swap config";
            out.not_applied.push(format!("context ({where_})"));
            if p.parallel > 1 {
                out.not_applied.push(format!("parallel ({where_})"));
            }
            if p.gpu_layers != GpuLayers::Max {
                out.not_applied.push(format!("gpu_layers ({where_})"));
            }
            if p.kv_cache.is_some() {
                out.not_applied.push(format!("kv_cache ({where_})"));
            }
            if p.flash_attention.is_some() {
                out.not_applied.push(format!("flash_attention ({where_})"));
            }
        }
        other => return Err(Error::Invalid(format!("{} is not launched from these mappings", other.display_name()))),
    }
    Ok(out)
}

/// Engines whose launch goes through `launch_args`.
pub fn uses_launch_args(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::KoboldCpp | EngineKind::Llamafile | EngineKind::MlxLm | EngineKind::LlamaSwap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::Thinking;
    use std::collections::BTreeMap;

    fn profile(engine: EngineKind) -> Profile {
        Profile {
            name: "t".into(),
            engine,
            model: "m".into(),
            context: 16384,
            parallel: 1,
            gpu_layers: GpuLayers::Max,
            kv_cache: None,
            flash_attention: None,
            thinking: Thinking::Off,
            port: None,
            temperature: Some(0.2),
            extra: BTreeMap::new(),
            args: vec![],
            env: BTreeMap::new(),
        }
    }

    #[test]
    fn koboldcpp_defaults() {
        let a = launch_args(EngineKind::KoboldCpp, &profile(EngineKind::KoboldCpp), "C:/m/q.gguf").unwrap();
        assert_eq!(
            a.command_line(),
            vec!["--model", "C:/m/q.gguf", "--host", "127.0.0.1", "--port", "5001", "--skiplauncher", "--contextsize", "16384"]
        );
        assert!(a.not_applied.is_empty());
    }

    #[test]
    fn koboldcpp_every_field() {
        let mut p = profile(EngineKind::KoboldCpp);
        p.parallel = 4;
        p.gpu_layers = GpuLayers::Count(30);
        p.flash_attention = Some(false);
        p.kv_cache = Some("Q8_0".into());
        p.port = Some(5050);
        p.extra.insert("usevulkan".into(), toml::Value::Boolean(true));
        p.extra.insert("--threads".into(), toml::Value::Integer(8));
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert_eq!(
            a.args,
            vec![
                "--model", "q.gguf", "--host", "127.0.0.1", "--port", "5050", "--skiplauncher", "--contextsize", "65536",
                "--gpulayers", "30", "--parallelrequests", "4", "--noflashattention", "--quantkv", "q8_0",
            ]
        );
        assert_eq!(a.extra_args, vec!["--threads", "8", "--usevulkan"]);
        assert_eq!(a.command_line().last().unwrap(), "--usevulkan");
        p.kv_cache = Some("iq4_nl".into());
        p.gpu_layers = GpuLayers::Off;
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--gpulayers", "0"]));
        assert!(!a.args.contains(&"--quantkv".to_string()));
        assert!(a.not_applied[0].starts_with("kv_cache iq4_nl"));
    }

    #[test]
    fn koboldcpp_limits() {
        let mut p = profile(EngineKind::KoboldCpp);
        p.context = 262_144;
        p.parallel = 40;
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--contextsize", "524288"]));
        assert!(a.args.windows(2).any(|w| w == ["--parallelrequests", "32"]));
        assert_eq!(a.not_applied.len(), 2);
    }

    #[test]
    fn llamafile_is_llama_server_with_server_mode() {
        let mut p = profile(EngineKind::Llamafile);
        p.parallel = 2;
        p.kv_cache = Some("q8_0".into());
        p.flash_attention = Some(true);
        p.extra.insert("gpu".into(), toml::Value::String("nvidia".into()));
        let a = launch_args(EngineKind::Llamafile, &p, "/m/q.gguf").unwrap();
        assert_eq!(
            a.args,
            vec![
                "--server", "-m", "/m/q.gguf", "-c", "32768", "-np", "2", "-ngl", "999", "--host", "127.0.0.1", "--port", "8080",
                "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0", "--jinja", "--reasoning-budget", "0", "--temp", "0.2",
            ]
        );
        assert_eq!(a.extra_args, vec!["--gpu", "nvidia"]);
        p.gpu_layers = GpuLayers::Count(12);
        let a = launch_args(EngineKind::Llamafile, &p, "/m/q.gguf").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["-ngl", "12"]));
    }

    #[test]
    fn mlx_lm_maps_what_it_has() {
        let mut p = profile(EngineKind::MlxLm);
        let a = launch_args(EngineKind::MlxLm, &p, "mlx-community/Qwen3-4B-4bit").unwrap();
        assert_eq!(a.args, vec!["--model", "mlx-community/Qwen3-4B-4bit", "--host", "127.0.0.1", "--port", "8080"]);
        assert_eq!(a.not_applied.len(), 1);
        assert!(a.not_applied[0].starts_with("context 16384"));
        p.parallel = 4;
        p.kv_cache = Some("q4_0".into());
        p.gpu_layers = GpuLayers::Off;
        p.flash_attention = Some(true);
        let a = launch_args(EngineKind::MlxLm, &p, "m").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--decode-concurrency", "4"]));
        assert!(a.args.windows(2).any(|w| w == ["--kv-bits", "4"]));
        assert_eq!(a.not_applied.len(), 4, "{:?}", a.not_applied);
    }

    #[test]
    fn llama_swap_takes_a_config() {
        let mut p = profile(EngineKind::LlamaSwap);
        p.port = Some(9292);
        p.kv_cache = Some("q8_0".into());
        p.extra.insert("watch-config".into(), toml::Value::Boolean(true));
        let a = launch_args(EngineKind::LlamaSwap, &p, "C:/ai/llama-swap.yaml").unwrap();
        assert_eq!(a.args, vec!["-config", "C:/ai/llama-swap.yaml", "-listen", "127.0.0.1:9292"]);
        assert_eq!(a.extra_args, vec!["--watch-config"]);
        assert!(a.not_applied.iter().all(|n| n.contains("llama-swap config")));
        assert_eq!(a.not_applied.len(), 2);
    }

    #[test]
    fn refuses_bad_input() {
        let p = profile(EngineKind::KoboldCpp);
        assert!(launch_args(EngineKind::KoboldCpp, &p, " ").is_err());
        assert!(launch_args(EngineKind::Vllm, &p, "m").is_err());
        let mut bad = p.clone();
        bad.parallel = 0;
        assert!(launch_args(EngineKind::KoboldCpp, &bad, "m").is_err());
        assert!(uses_launch_args(EngineKind::MlxLm));
        assert!(!uses_launch_args(EngineKind::LlamaCpp));
        assert_eq!(default_port(EngineKind::KoboldCpp), 5001);
        assert_eq!(default_port(EngineKind::MlxLm), 8080);
    }
}
