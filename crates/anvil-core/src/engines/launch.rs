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
//!   q5_1, q4_0), `--skiplauncher` (no GUI launcher), `--jinja` (use the model's chat template)
//!   and `--jinjathink {default,true,false}` (checked against `koboldcpp.exe --help`).
//! - llamafile 0.10.6, docs/cli_arguments.md: llama-server's flags plus `--server`; GPU offload
//!   is opt-in with `-ngl 999` (docs/support.md).
//! - MLX-LM 0.32.2, mlx_lm/server.py: `--model`, `--host`, `--port` (default 8080; Anvil uses
//!   8090), `--decode-concurrency`, `--kv-bits`, `--max-tokens` (default 512, the cap for a
//!   request that sends no `max_tokens`), `--temp` (default 0.0), `--chat-template-args` (JSON
//!   for the tokenizer's `apply_chat_template`, e.g. `{"enable_thinking":false}`; added in
//!   0.24.1, May 2025; a request's `chat_template_kwargs` is merged over it) and
//!   `--trust-remote-code` (off unless the profile's `[extra]` sets it). It has no context or GPU
//!   layer flag.
//! - llama-swap v278, llama-swap.go: `-config`, `-listen`. Model settings live in its YAML.

use serde::{Deserialize, Serialize};

use super::EngineKind;
use crate::profiles::{GpuLayers, Profile, Thinking};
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

/// KV cache types Ollama's `OLLAMA_KV_CACHE_TYPE` accepts.
pub const OLLAMA_KV: &[&str] = &["f16", "q8_0", "q4_0"];

/// Profile fields LM Studio and Ollama have no way to take from Anvil, with where to set them,
/// so the start notice and console can say so instead of dropping them silently.
pub fn server_not_applied(p: &Profile) -> Vec<String> {
    let mut out = Vec::new();
    match p.engine {
        EngineKind::LmStudio => {
            if let GpuLayers::Count(n) = p.gpu_layers {
                out.push(format!("gpu_layers {n} (lms load takes max, off or a ratio; add --gpu 0.5 to the raw arguments)"));
            }
            if let Some(kv) = &p.kv_cache {
                out.push(format!("kv_cache {kv} (set it in LM Studio's model load settings)"));
            }
            if p.flash_attention.is_some() {
                out.push("flash_attention (set it in LM Studio's model load settings)".into());
            }
        }
        EngineKind::Ollama => {
            if p.gpu_layers != GpuLayers::Max {
                out.push("gpu_layers (Ollama takes num_gpu per model, in a Modelfile)".into());
            }
            if let Some(kv) = p.kv_cache.as_deref().filter(|k| !OLLAMA_KV.contains(k)) {
                out.push(format!("kv_cache {kv} (Ollama takes f16, q8_0 or q4_0)"));
            }
            if p.kv_cache.as_deref().is_some_and(|k| k != "f16") && p.flash_attention == Some(false) {
                out.push("kv_cache (Ollama quantizes the KV cache only with flash attention on)".into());
            }
        }
        _ => {}
    }
    out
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
            // Without --jinja KoboldCpp formats chats with its own ChatML guess and ignores the
            // request's `chat_template_kwargs`, so "thinking off" did nothing: on 2026-11-30 a
            // Qwen3.5 quick suite came back "thinking forced by engine" on 9 of 9 requests.
            // --jinjathink sets the template's thinking switch for every request.
            out.args.push(s("--jinja"));
            match p.thinking {
                Thinking::Off => out.args.extend([s("--jinjathink"), s("false")]),
                Thinking::On => out.args.extend([s("--jinjathink"), s("true")]),
                Thinking::Default => {}
            }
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
            // The server caps a request without `max_tokens` at 512 tokens, which cut chat
            // answers short. The profile's context is the budget every other engine gets.
            out.args.extend([s("--max-tokens"), p.context.max(1).to_string()]);
            if let Some(t) = p.temperature {
                out.args.extend([s("--temp"), t.to_string()]);
            }
            // Thinking is also sent per request (`chat_template_kwargs`); the server default
            // covers clients that send nothing, like KoboldCpp's --jinjathink.
            match p.thinking {
                Thinking::Off => out.args.extend([s("--chat-template-args"), s(r#"{"enable_thinking":false}"#)]),
                Thinking::On => out.args.extend([s("--chat-template-args"), s(r#"{"enable_thinking":true}"#)]),
                Thinking::Default => {}
            }
            if p.parallel > 1 {
                out.args.extend([s("--decode-concurrency"), p.parallel.to_string()]);
            }
            out.not_applied.push(format!("context {} (MLX-LM has no context flag; it uses the model's own, and caps each answer at {} tokens)", p.context, p.context.max(1)));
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

/// The environment for `ollama serve` from a profile: its own variables, plus
/// `OLLAMA_HOST=127.0.0.1:<port>` when the profile names a port and does not set `OLLAMA_HOST`
/// itself. `ollama serve` has no port flag; without this a profile's port was ignored and the
/// server always took 11434, which the Ollama tray app already holds right after the winget
/// install (the start then failed with "Only one usage of each socket address").
///
/// The profile's model settings go to Ollama's server variables too (a variable the profile sets
/// itself wins): `OLLAMA_CONTEXT_LENGTH` (context per request), `OLLAMA_NUM_PARALLEL`,
/// `OLLAMA_FLASH_ATTENTION` and `OLLAMA_KV_CACHE_TYPE` (f16, q8_0 or q4_0). Before, every field
/// but the port was ignored.
pub fn ollama_env(p: &Profile) -> std::collections::BTreeMap<String, String> {
    let mut env = p.env.clone();
    if let Some(port) = p.port {
        env.entry("OLLAMA_HOST".into()).or_insert_with(|| format!("127.0.0.1:{port}"));
    }
    if p.context > 0 {
        env.entry("OLLAMA_CONTEXT_LENGTH".into()).or_insert_with(|| p.context.to_string());
    }
    if p.parallel > 1 {
        env.entry("OLLAMA_NUM_PARALLEL".into()).or_insert_with(|| p.parallel.to_string());
    }
    if let Some(fa) = p.flash_attention {
        env.entry("OLLAMA_FLASH_ATTENTION".into()).or_insert_with(|| if fa { "1".into() } else { "0".into() });
    }
    if let Some(kv) = p.kv_cache.as_deref().filter(|k| OLLAMA_KV.contains(k)) {
        env.entry("OLLAMA_KV_CACHE_TYPE".into()).or_insert_with(|| kv.to_string());
    }
    env
}

/// The port `ollama serve` will listen on for a profile (its `OLLAMA_HOST` wins).
pub fn ollama_port(p: &Profile) -> u16 {
    ollama_env(p).get("OLLAMA_HOST").and_then(|h| h.rsplit(':').next()?.trim_end_matches('/').parse().ok()).unwrap_or(11434)
}

/// Temp folders a stopped one-file PyInstaller program (KoboldCpp's Windows and Linux builds)
/// leaves behind. Its bootloader unpacks about 1.1 GB into `<temp>/_MEI<pid><n>` and deletes
/// it on a clean exit, but Anvil stops engines by killing the process tree, so the folder
/// stayed: one per start, seen on 2026-11-30 as `_MEI430042` for PID 43004. Returns the
/// entries of `names` (a temp folder listing) that belong to `pid`: `_MEI<pid>` followed by
/// one or two digits.
pub fn pyinstaller_leftovers(names: &[String], pid: u32) -> Vec<String> {
    let prefix = format!("_MEI{pid}");
    names
        .iter()
        .filter(|n| n.strip_prefix(&prefix).is_some_and(|rest| (1..=2).contains(&rest.len()) && rest.chars().all(|c| c.is_ascii_digit())))
        .cloned()
        .collect()
}

/// Engines whose launch goes through `launch_args`.
pub fn uses_launch_args(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::KoboldCpp | EngineKind::Llamafile | EngineKind::MlxLm | EngineKind::LlamaSwap)
}

#[cfg(test)]
mod tests {
    use super::*;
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
            vec!["--model", "C:/m/q.gguf", "--host", "127.0.0.1", "--port", "5001", "--skiplauncher", "--contextsize", "16384", "--jinja", "--jinjathink", "false"]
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
                "--jinja", "--jinjathink", "false", "--gpulayers", "30", "--parallelrequests", "4", "--noflashattention", "--quantkv", "q8_0",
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
    fn koboldcpp_thinking_goes_through_its_jinja_switch() {
        let mut p = profile(EngineKind::KoboldCpp);
        p.thinking = Thinking::On;
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--jinjathink", "true"]));
        p.thinking = Thinking::Default;
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.contains(&"--jinja".to_string()));
        assert!(!a.args.contains(&"--jinjathink".to_string()), "left to the model");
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
        assert_eq!(
            a.args,
            vec![
                "--model", "mlx-community/Qwen3-4B-4bit", "--host", "127.0.0.1", "--port", "8090", "--max-tokens", "16384", "--temp", "0.2",
                "--chat-template-args", r#"{"enable_thinking":false}"#,
            ]
        );
        // The JSON reaches the server as one argument (no shell in between).
        let json: serde_json::Value = serde_json::from_str(&a.args[11]).unwrap();
        assert_eq!(json["enable_thinking"], false);
        assert!(!a.args.iter().any(|x| x == "--trust-remote-code"), "off unless [extra] asks");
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
        p.thinking = Thinking::On;
        p.temperature = None;
        p.extra.insert("trust-remote-code".into(), toml::Value::Boolean(true));
        let a = launch_args(EngineKind::MlxLm, &p, "/Users/me/Anvil/models/mlx/o/n").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--chat-template-args", r#"{"enable_thinking":true}"#]));
        assert!(!a.args.iter().any(|x| x == "--temp"));
        assert_eq!(a.extra_args, vec!["--trust-remote-code"]);
        p.thinking = Thinking::Default;
        let a = launch_args(EngineKind::MlxLm, &p, "m").unwrap();
        assert!(!a.args.iter().any(|x| x == "--chat-template-args"), "the model's own default");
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
    fn ollama_takes_its_port_from_ollama_host() {
        let mut p = profile(EngineKind::Ollama);
        assert!(!ollama_env(&p).contains_key("OLLAMA_HOST"));
        assert_eq!(ollama_port(&p), 11434);
        p.port = Some(11500);
        assert_eq!(ollama_env(&p).get("OLLAMA_HOST").map(String::as_str), Some("127.0.0.1:11500"));
        assert_eq!(ollama_port(&p), 11500);
        p.env.insert("OLLAMA_HOST".into(), "http://127.0.0.1:11600".into());
        assert_eq!(ollama_env(&p).get("OLLAMA_HOST").map(String::as_str), Some("http://127.0.0.1:11600"), "the profile's own value wins");
        assert_eq!(ollama_port(&p), 11600);
    }

    #[test]
    fn ollama_gets_the_profile_settings_as_server_variables() {
        let mut p = profile(EngineKind::Ollama);
        p.context = 32768;
        p.parallel = 2;
        p.flash_attention = Some(true);
        p.kv_cache = Some("q8_0".into());
        let env = ollama_env(&p);
        assert_eq!(env.get("OLLAMA_CONTEXT_LENGTH").map(String::as_str), Some("32768"));
        assert_eq!(env.get("OLLAMA_NUM_PARALLEL").map(String::as_str), Some("2"));
        assert_eq!(env.get("OLLAMA_FLASH_ATTENTION").map(String::as_str), Some("1"));
        assert_eq!(env.get("OLLAMA_KV_CACHE_TYPE").map(String::as_str), Some("q8_0"));
        p.env.insert("OLLAMA_CONTEXT_LENGTH".into(), "4096".into());
        assert_eq!(ollama_env(&p).get("OLLAMA_CONTEXT_LENGTH").map(String::as_str), Some("4096"), "the profile's own variable wins");
        assert!(server_not_applied(&p).is_empty());
        p.kv_cache = Some("q5_1".into());
        p.gpu_layers = GpuLayers::Count(20);
        assert!(!ollama_env(&p).contains_key("OLLAMA_KV_CACHE_TYPE"));
        assert_eq!(server_not_applied(&p).len(), 2);
    }

    #[test]
    fn lm_studio_says_what_it_cannot_take() {
        let mut p = profile(EngineKind::LmStudio);
        assert!(server_not_applied(&p).is_empty());
        p.gpu_layers = GpuLayers::Count(30);
        p.kv_cache = Some("q8_0".into());
        p.flash_attention = Some(true);
        let n = server_not_applied(&p);
        assert_eq!(n.len(), 3, "{n:?}");
        assert!(n[0].starts_with("gpu_layers 30"));
    }

    #[test]
    fn koboldcpp_temp_folders_of_one_process_only() {
        let names: Vec<String> = ["_MEI430042", "_MEI4300", "_MEI43004123", "_MEI430041", "other", "_MEI12345"].iter().map(|s| s.to_string()).collect();
        assert_eq!(pyinstaller_leftovers(&names, 43004), vec!["_MEI430042", "_MEI430041"]);
        assert!(pyinstaller_leftovers(&names, 1).is_empty());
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
        assert_eq!(default_port(EngineKind::MlxLm), 8090, "not llamafile's and llama-swap's 8080");
    }
}
