//! Profile fields mapped onto the launch arguments of the engines Anvil can start as one local
//! executable: KoboldCpp, llamafile, MLX-LM and llama-swap. (llama.cpp, LM Studio, Ollama and
//! Strata keep their own mappings in `profiles.rs` and `strata.rs`.)
//!
//! Every mapping returns the arguments it built, the profile's `[extra]` table as an explicit
//! extra-args list (passed through verbatim, after the mapped ones), and the fields this engine
//! has no flag for, so the console can say what was not applied instead of dropping it silently.
//! `thinking` and the samplers are also request settings (`Profile::request_overrides`), so an
//! engine without a launch flag for them still gets them with every request Anvil makes.
//!
//! Auto (context, parallel, GPU layers) adds no flag, so each engine's own default decides:
//! KoboldCpp fits GPU layers itself (`--gpulayers -1`, its default) and uses 16384 tokens;
//! LM Studio and Ollama size the model themselves. llamafile is the exception for GPU layers:
//! it keeps NVIDIA and AMD GPUs off unless `-ngl` is given (docs/support.md), so Auto offloads
//! every layer like Max.
//!
//! Flags were checked against each project's source:
//! - KoboldCpp 1.126.1, koboldcpp.py argparse (2026-12-06): `--model`, `--host`, `--port`,
//!   `--contextsize` (256 to 524288, default 16384), `--gpulayers` (default -1, autofit),
//!   `--parallelrequests` (up to 32), `--noflashattention` (flash attention is on by default),
//!   `--quantkv` (f16, bf16, q8_0, q5_1, q4_0; one type for K and V), `--skiplauncher`,
//!   `--jinja`, `--jinjathink {default,true,false}`, `--moecpu [N]` (no value: every layer),
//!   `--moeexperts`, `--batchsize` (16 to 4096 in powers of two), `--threads`, `--blasthreads`,
//!   `--usemlock`, `--autofitpadding` (MB kept free by autofit), `--tensor_split` (ratios as
//!   separate arguments), `--maingpu`, `--mmproj`, `--draftmodel`, `--draftamount`. It reads
//!   the model without memory mapping unless `--usemmap` is given.
//! - llamafile 0.10.x, docs/cli_arguments.md (2026-12-06): llama-server's flags plus
//!   `--server`; it documents the old spellings (`--mlock`, `--no-mmap`, `--draft-max`,
//!   `--model-draft`) and translates them for its newer llama.cpp, so those are used.
//! - MLX-LM, mlx_lm/server.py on main (2026-12-06): `--model`, `--host`, `--port` (default
//!   8080; Anvil uses 8090), `--decode-concurrency`, `--kv-bits`, `--max-tokens` (default 512,
//!   the cap for a request that sends no `max_tokens`), `--temp`, `--top-p`, `--top-k`,
//!   `--min-p`, `--draft-model`, `--num-draft-tokens`, `--chat-template-args` (JSON for the
//!   tokenizer's `apply_chat_template`, e.g. `{"enable_thinking":false}`; a request's
//!   `chat_template_kwargs` is merged over it) and `--trust-remote-code` (off unless the
//!   profile's `[extra]` sets it). It has no context or GPU layer flag.
//! - llama-swap v278, llama-swap.go: `-config`, `-listen`. Model settings live in its YAML.

use serde::{Deserialize, Serialize};

use super::flags::LlamaNames;
use super::EngineKind;
use crate::profiles::{CpuMoe, GpuLayers, Mmproj, Profile, Thinking};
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

/// The profile editor's memory line when the context is Auto: who sizes it, instead of an
/// estimate for a context Anvil would have to invent. `model_alone_bytes` is Anvil's estimate
/// for the weights, recurrent state and overhead without any KV cache, when a GGUF was read.
/// llama.cpp's `--fit` floor (4096 tokens, `fit_params_min_ctx`) checked against
/// common/common.h on master, 2026-12-06.
pub fn auto_context_note(engine: EngineKind, model_alone_bytes: Option<u64>) -> String {
    let who = match engine {
        EngineKind::LlamaCpp => "llama.cpp's --fit sizes it when the server starts: the model's own context, cut to what fits in free memory (not below 4096 tokens)".to_string(),
        EngineKind::LmStudio => "LM Studio sizes it when it loads the model".to_string(),
        EngineKind::Ollama => "Ollama sizes it from the GPU's memory".to_string(),
        EngineKind::KoboldCpp => "KoboldCpp uses its own default (16384 tokens)".to_string(),
        EngineKind::MlxLm => "MLX-LM uses the model's own context".to_string(),
        other => format!("{} sizes it when it starts", other.display_name()),
    };
    let alone = model_alone_bytes.map(|b| format!(" The model alone needs about {:.1} GB.", b as f64 / 1e9)).unwrap_or_default();
    format!("Context is Auto: {who}, so there is no total to estimate here.{alone} Once it runs, the engine panel shows the context it chose and the memory it took.")
}

/// The performance fields a profile sets, as `(label, value)` for not-applied notes, in the
/// order the editor shows them. `kv_cache_v` only counts when it differs from `kv_cache`.
fn performance_fields(p: &Profile) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    match p.cpu_moe {
        Some(CpuMoe::All) => out.push(("MoE on CPU", "all".to_string())),
        Some(CpuMoe::Layers(n)) => out.push(("MoE on CPU", format!("{n} layers"))),
        None => {}
    }
    let numbers = [
        ("experts", p.experts),
        ("batch", p.batch),
        ("ubatch", p.ubatch),
        ("threads", p.threads),
        ("batch threads", p.threads_batch),
        ("fit target", p.fit_target),
        ("main GPU", p.main_gpu),
    ];
    for (label, v) in numbers {
        if let Some(v) = v {
            out.push((label, v.to_string()));
        }
    }
    if p.mlock {
        out.push(("lock in RAM", "on".into()));
    }
    if p.no_mmap {
        out.push(("no memory map", "on".into()));
    }
    if let Some(ts) = &p.tensor_split {
        out.push(("tensor split", ts.clone()));
    }
    if let Mmproj::File(f) = p.mmproj_choice() {
        out.push(("vision projector", file_name(f)));
    }
    if let Some(d) = p.draft() {
        out.push(("draft model", file_name(d)));
    }
    if let Some(v) = p.kv_cache_v.as_deref().filter(|v| Some(*v) != p.kv_cache.as_deref()) {
        out.push(("V cache", v.to_string()));
    }
    out
}

/// The last part of a path, for messages (never the full path).
fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// Profile fields that LM Studio, Ollama, llama.cpp and Strata have no way to take from Anvil's
/// start, with where to set them, so the start notice and console can say so instead of
/// dropping them silently. (KoboldCpp, llamafile, MLX-LM and llama-swap report theirs from
/// `launch_args`.)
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
                out.push("flash_attention (lms load has no flag; Reload with this profile sets it, or LM Studio's model load settings)".into());
            }
            for (label, value) in performance_fields(p) {
                let where_ = match label {
                    "batch" => "lms load has no flag; Reload with this profile sets it as the eval batch size",
                    "experts" => "lms load has no flag; Reload with this profile sets it",
                    "MoE on CPU" => "LM Studio's model load settings: offload expert weights to the CPU",
                    _ => "set it in LM Studio's model load settings",
                };
                out.push(format!("{label} {value} ({where_})"));
            }
            if let Some(m) = p.min_p {
                out.push(format!("min_p {m} (LM Studio does not list it as a request field; set it in the model's settings in LM Studio)"));
            }
        }
        EngineKind::Ollama => {
            if matches!(p.gpu_layers, GpuLayers::Off | GpuLayers::Count(_)) {
                out.push("gpu_layers (Ollama takes num_gpu per model, in a Modelfile)".into());
            }
            if let Some(kv) = p.kv_cache.as_deref().filter(|k| !OLLAMA_KV.contains(k)) {
                out.push(format!("kv_cache {kv} (Ollama takes f16, q8_0 or q4_0)"));
            }
            if p.kv_cache.as_deref().is_some_and(|k| k != "f16") && p.flash_attention == Some(false) {
                out.push("kv_cache (Ollama quantizes the KV cache only with flash attention on)".into());
            }
            for (label, value) in performance_fields(p) {
                let where_ = match label {
                    "batch" => "Ollama takes num_batch per model, in a Modelfile",
                    "threads" => "Ollama takes num_thread per model, in a Modelfile",
                    "main GPU" => "Ollama takes main_gpu per model, in a Modelfile",
                    "V cache" => "Ollama sets one type for K and V with OLLAMA_KV_CACHE_TYPE",
                    _ => "Ollama has no setting for it",
                };
                out.push(format!("{label} {value} ({where_})"));
            }
            for (name, set) in [("top_k", p.top_k.map(|v| v.to_string())), ("min_p", p.min_p.map(|v| v.to_string())), ("repeat_penalty", p.repeat_penalty.map(|v| v.to_string()))] {
                if let Some(v) = set {
                    out.push(format!("{name} {v} (Ollama's OpenAI API ignores it; set PARAMETER {name} in a Modelfile)"));
                }
            }
        }
        EngineKind::LlamaCpp => {
            if let Some(n) = p.experts {
                out.push(format!("experts {n} (llama.cpp takes it as --override-kv <arch>.expert_used_count=int:{n} in the raw arguments)"));
            }
        }
        EngineKind::Strata => {
            for (label, value) in performance_fields(p) {
                out.push(format!("{label} {value} (Strata takes its settings from the run config)"));
            }
        }
        _ => {}
    }
    out
}

/// KV cache types KoboldCpp's `--quantkv` accepts.
pub const KOBOLD_KV: &[&str] = &["f16", "bf16", "q8_0", "q5_1", "q4_0"];

/// Batch sizes KoboldCpp's `--batchsize` accepts.
pub const KOBOLD_BATCH: &[u32] = &[16, 32, 64, 128, 256, 512, 1024, 2048, 4096];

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
            out.args = vec![s("--model"), s(model), s("--host"), s("127.0.0.1"), s("--port"), port, s("--skiplauncher")];
            if let Some(ctx) = p.total_context() {
                out.args.extend([s("--contextsize"), ctx.clamp(256, 524_288).to_string()]);
                if ctx > 524_288 {
                    out.not_applied.push(format!("context {ctx} (KoboldCpp allows at most 524288 in total; 524288 used)"));
                }
            }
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
            match p.gpu_layers {
                // KoboldCpp's default (-1) fits as many layers as the GPU holds.
                GpuLayers::Auto | GpuLayers::Max => {}
                GpuLayers::Off => out.args.extend([s("--gpulayers"), s("0")]),
                GpuLayers::Count(n) => out.args.extend([s("--gpulayers"), n.to_string()]),
            }
            if let Some(par) = p.parallel.filter(|n| *n > 1) {
                out.args.extend([s("--parallelrequests"), par.min(32).to_string()]);
                if par > 32 {
                    out.not_applied.push(format!("parallel {par} (KoboldCpp allows at most 32; 32 used)"));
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
            match p.cpu_moe {
                Some(CpuMoe::All) => out.args.push(s("--moecpu")),
                Some(CpuMoe::Layers(n)) => out.args.extend([s("--moecpu"), n.to_string()]),
                None => {}
            }
            if let Some(n) = p.experts {
                out.args.extend([s("--moeexperts"), n.to_string()]);
            }
            if let Some(b) = p.batch {
                if KOBOLD_BATCH.contains(&b) {
                    out.args.extend([s("--batchsize"), b.to_string()]);
                } else {
                    out.not_applied.push(format!("batch {b} (KoboldCpp takes 16, 32, 64, 128, 256, 512, 1024, 2048 or 4096)"));
                }
            }
            if let Some(u) = p.ubatch {
                out.not_applied.push(format!("ubatch {u} (KoboldCpp has no physical batch setting)"));
            }
            if let Some(t) = p.threads {
                out.args.extend([s("--threads"), t.to_string()]);
            }
            if let Some(t) = p.threads_batch {
                out.args.extend([s("--blasthreads"), t.to_string()]);
            }
            if p.mlock {
                out.args.push(s("--usemlock"));
            }
            // no_mmap: KoboldCpp reads the model without memory mapping unless --usemmap.
            if let Some(t) = p.fit_target {
                out.args.extend([s("--autofitpadding"), t.to_string()]);
            }
            if let Some(ts) = p.tensor_split.as_deref().and_then(crate::profiles::parse_tensor_split) {
                out.args.push(s("--tensor_split"));
                out.args.extend(ts.iter().map(|v| v.to_string()));
            }
            if let Some(g) = p.main_gpu {
                out.args.extend([s("--maingpu"), g.to_string()]);
            }
            if let Mmproj::File(f) = p.mmproj_choice() {
                out.args.extend([s("--mmproj"), s(f)]);
            }
            if let Some(d) = p.draft() {
                out.args.extend([s("--draftmodel"), s(d)]);
                if let Some(n) = p.draft_max {
                    out.args.extend([s("--draftamount"), n.to_string()]);
                }
                if let Some(n) = p.draft_min {
                    out.not_applied.push(format!("draft min {n} (KoboldCpp has no setting for it)"));
                }
            }
            if let Some(v) = p.kv_cache_v.as_deref().filter(|v| Some(*v) != p.kv_cache.as_deref()) {
                out.not_applied.push(format!("V cache {v} (KoboldCpp sets one type for K and V with --quantkv)"));
            }
        }
        EngineKind::Llamafile => {
            let mut a = vec![s("--server")];
            let mut base = p.clone();
            base.extra.clear();
            base.args.clear();
            // llamafile documents `-ngl 999` for full offload, and keeps NVIDIA and AMD GPUs off
            // without it, so Auto offloads everything too.
            if matches!(base.gpu_layers, GpuLayers::Auto | GpuLayers::Max) {
                base.gpu_layers = GpuLayers::Count(999);
            }
            if let Some(n) = base.experts.take() {
                out.not_applied.push(format!("experts {n} (llamafile takes it as --override-kv <arch>.expert_used_count=int:{n} in the raw arguments)"));
            }
            // llama_server_args defaults the port to 8080, which is llamafile's default too.
            a.append(&mut base.llama_server_args_with(model, LlamaNames::LEGACY));
            out.args = a;
        }
        EngineKind::MlxLm => {
            out.args = vec![s("--model"), s(model), s("--host"), s("127.0.0.1"), s("--port"), port];
            // The server caps a request without `max_tokens` at 512 tokens, which cut chat
            // answers short. The profile's context is the budget every other engine gets; with
            // Auto, 32768 keeps long answers whole.
            out.args.extend([s("--max-tokens"), p.context.unwrap_or(MLX_AUTO_MAX_TOKENS).max(1).to_string()]);
            if let Some(t) = p.temperature {
                out.args.extend([s("--temp"), t.to_string()]);
            }
            if let Some(v) = p.top_p {
                out.args.extend([s("--top-p"), v.to_string()]);
            }
            if let Some(v) = p.top_k {
                out.args.extend([s("--top-k"), v.to_string()]);
            }
            if let Some(v) = p.min_p {
                out.args.extend([s("--min-p"), v.to_string()]);
            }
            // Thinking is also sent per request (`chat_template_kwargs`); the server default
            // covers clients that send nothing, like KoboldCpp's --jinjathink.
            match p.thinking {
                Thinking::Off => out.args.extend([s("--chat-template-args"), s(r#"{"enable_thinking":false}"#)]),
                Thinking::On => out.args.extend([s("--chat-template-args"), s(r#"{"enable_thinking":true}"#)]),
                Thinking::Default => {}
            }
            if let Some(par) = p.parallel.filter(|n| *n > 1) {
                out.args.extend([s("--decode-concurrency"), par.to_string()]);
            }
            if let Some(d) = p.draft() {
                out.args.extend([s("--draft-model"), s(d)]);
                if let Some(n) = p.draft_max {
                    out.args.extend([s("--num-draft-tokens"), n.to_string()]);
                }
            }
            if let Some(c) = p.context {
                out.not_applied.push(format!("context {c} (MLX-LM has no context flag; it uses the model's own, and caps each answer at {c} tokens)"));
            }
            if matches!(p.gpu_layers, GpuLayers::Off | GpuLayers::Count(_)) {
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
                if out.args.iter().any(|a| a == "--kv-bits") && p.parallel.is_some_and(|n| n > 1) {
                    out.not_applied.push(s("parallel batching (MLX-LM turns batching off when the KV cache is quantized)"));
                }
            }
            for (label, value) in performance_fields(p) {
                if label == "draft model" {
                    continue;
                }
                out.not_applied.push(format!("{label} {value} (MLX-LM has no flag for it)"));
            }
            if let (Some(n), Some(_)) = (p.draft_min, p.draft()) {
                out.not_applied.push(format!("draft min {n} (MLX-LM has no flag for it)"));
            }
        }
        EngineKind::LlamaSwap => {
            out.args = vec![s("-config"), s(model), s("-listen"), format!("127.0.0.1:{port}")];
            let where_ = "set it in the model's cmd in the llama-swap config";
            if let Some(c) = p.context {
                out.not_applied.push(format!("context {c} ({where_})"));
            }
            if let Some(par) = p.parallel.filter(|n| *n > 1) {
                out.not_applied.push(format!("parallel {par} ({where_})"));
            }
            if matches!(p.gpu_layers, GpuLayers::Off | GpuLayers::Count(_)) {
                out.not_applied.push(format!("gpu_layers ({where_})"));
            }
            if p.kv_cache.is_some() {
                out.not_applied.push(format!("kv_cache ({where_})"));
            }
            if p.flash_attention.is_some() {
                out.not_applied.push(format!("flash_attention ({where_})"));
            }
            for (label, value) in performance_fields(p) {
                out.not_applied.push(format!("{label} {value} ({where_})"));
            }
        }
        other => return Err(Error::Invalid(format!("{} is not launched from these mappings", other.display_name()))),
    }
    Ok(out)
}

/// The answer cap MLX-LM gets when the context is Auto (`--max-tokens`; the server's own
/// default of 512 cut answers short for clients that send no `max_tokens`).
pub const MLX_AUTO_MAX_TOKENS: u64 = 32_768;

/// The environment for `ollama serve` from a profile: its own variables, plus
/// `OLLAMA_HOST=127.0.0.1:<port>` when the profile names a port and does not set `OLLAMA_HOST`
/// itself. `ollama serve` has no port flag; without this a profile's port was ignored and the
/// server always took 11434, which the Ollama tray app already holds right after the winget
/// install (the start then failed with "Only one usage of each socket address").
///
/// The profile's model settings go to Ollama's server variables too (a variable the profile sets
/// itself wins): `OLLAMA_CONTEXT_LENGTH` (context per request) only when a context is chosen, so
/// Auto keeps Ollama's own default (sized to the GPU's memory), `OLLAMA_NUM_PARALLEL`,
/// `OLLAMA_FLASH_ATTENTION` and `OLLAMA_KV_CACHE_TYPE` (f16, q8_0 or q4_0).
pub fn ollama_env(p: &Profile) -> std::collections::BTreeMap<String, String> {
    let mut env = p.env.clone();
    if let Some(port) = p.port {
        env.entry("OLLAMA_HOST".into()).or_insert_with(|| format!("127.0.0.1:{port}"));
    }
    if let Some(c) = p.context {
        env.entry("OLLAMA_CONTEXT_LENGTH".into()).or_insert_with(|| c.to_string());
    }
    if let Some(par) = p.parallel.filter(|n| *n > 1) {
        env.entry("OLLAMA_NUM_PARALLEL".into()).or_insert_with(|| par.to_string());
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

    fn profile(engine: EngineKind) -> Profile {
        Profile { name: "t".into(), engine, model: "m".into(), context: Some(16384), parallel: Some(1), gpu_layers: GpuLayers::Max, temperature: Some(0.2), ..Profile::default() }
    }

    fn auto(engine: EngineKind) -> Profile {
        Profile { name: "t".into(), engine, model: "m".into(), ..Profile::default() }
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
    fn koboldcpp_auto_leaves_its_own_defaults() {
        let a = launch_args(EngineKind::KoboldCpp, &auto(EngineKind::KoboldCpp), "q.gguf").unwrap();
        assert_eq!(a.args, vec!["--model", "q.gguf", "--host", "127.0.0.1", "--port", "5001", "--skiplauncher", "--jinja", "--jinjathink", "false"]);
        assert!(a.not_applied.is_empty());
    }

    #[test]
    fn koboldcpp_every_field() {
        let mut p = profile(EngineKind::KoboldCpp);
        p.parallel = Some(4);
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
    fn koboldcpp_performance_fields() {
        let mut p = auto(EngineKind::KoboldCpp);
        p.cpu_moe = Some(CpuMoe::Layers(20));
        p.experts = Some(6);
        p.batch = Some(1024);
        p.ubatch = Some(256);
        p.threads = Some(8);
        p.threads_batch = Some(16);
        p.mlock = true;
        p.no_mmap = true;
        p.fit_target = Some(1536);
        p.tensor_split = Some("3,1".into());
        p.main_gpu = Some(1);
        p.mmproj = Some("C:/m/mmproj-F16.gguf".into());
        p.draft_model = Some("C:/m/d.gguf".into());
        p.draft_max = Some(8);
        p.draft_min = Some(1);
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        let tail: Vec<&str> = a.args[10..].iter().map(String::as_str).collect();
        assert_eq!(
            tail,
            vec![
                "--moecpu", "20", "--moeexperts", "6", "--batchsize", "1024", "--threads", "8", "--blasthreads", "16", "--usemlock",
                "--autofitpadding", "1536", "--tensor_split", "3", "1", "--maingpu", "1", "--mmproj", "C:/m/mmproj-F16.gguf",
                "--draftmodel", "C:/m/d.gguf", "--draftamount", "8",
            ]
        );
        assert_eq!(a.not_applied.len(), 2, "{:?}", a.not_applied);
        assert!(a.not_applied[0].starts_with("ubatch 256") && a.not_applied[1].starts_with("draft min 1"));
        p.cpu_moe = Some(CpuMoe::All);
        p.batch = Some(1000);
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.contains(&"--moecpu".to_string()) && !a.args.contains(&"--batchsize".to_string()));
        assert!(a.not_applied.iter().any(|n| n.starts_with("batch 1000")));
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
        p.context = Some(262_144);
        p.parallel = Some(40);
        let a = launch_args(EngineKind::KoboldCpp, &p, "q.gguf").unwrap();
        assert!(a.args.windows(2).any(|w| w == ["--contextsize", "524288"]));
        assert!(a.args.windows(2).any(|w| w == ["--parallelrequests", "32"]));
        assert_eq!(a.not_applied.len(), 2);
    }

    #[test]
    fn llamafile_is_llama_server_with_server_mode() {
        let mut p = profile(EngineKind::Llamafile);
        p.parallel = Some(2);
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
    fn llamafile_auto_still_uses_the_gpu_and_old_spellings() {
        let mut p = auto(EngineKind::Llamafile);
        p.mlock = true;
        p.no_mmap = true;
        p.draft_model = Some("/m/d.gguf".into());
        p.draft_max = Some(8);
        p.experts = Some(4);
        p.args = vec!["--no-warmup".into()];
        let a = launch_args(EngineKind::Llamafile, &p, "/m/q.gguf").unwrap();
        assert_eq!(&a.args[..6], &["--server", "-m", "/m/q.gguf", "-ngl", "999", "--host"], "no -c, no -np: llamafile sizes them");
        for w in [["--mlock", "--no-mmap"], ["--model-draft", "/m/d.gguf"], ["--draft-max", "8"]] {
            assert!(a.args.windows(2).any(|x| x == w), "{w:?} in {:?}", a.args);
        }
        assert_eq!(a.extra_args, vec!["--no-warmup"], "raw arguments once, after the mapped ones");
        assert!(!a.args.contains(&"--no-warmup".to_string()));
        assert!(a.not_applied[0].starts_with("experts 4"));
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
        p.parallel = Some(4);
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
    fn mlx_lm_auto_samplers_and_draft() {
        let mut p = auto(EngineKind::MlxLm);
        p.thinking = Thinking::Default;
        p.top_p = Some(0.9);
        p.top_k = Some(40);
        p.min_p = Some(0.05);
        p.repeat_penalty = Some(1.1);
        p.draft_model = Some("mlx-community/Qwen3-0.6B-4bit".into());
        p.draft_max = Some(4);
        p.threads = Some(8);
        let a = launch_args(EngineKind::MlxLm, &p, "m").unwrap();
        assert_eq!(
            a.args,
            vec![
                "--model", "m", "--host", "127.0.0.1", "--port", "8090", "--max-tokens", "32768", "--top-p", "0.9", "--top-k", "40", "--min-p", "0.05",
                "--draft-model", "mlx-community/Qwen3-0.6B-4bit", "--num-draft-tokens", "4",
            ]
        );
        // Repeat penalty has no server flag: it goes with each request as repetition_penalty.
        assert_eq!(a.not_applied, vec!["threads 8 (MLX-LM has no flag for it)"]);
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
        assert!(launch_args(EngineKind::LlamaSwap, &auto(EngineKind::LlamaSwap), "c.yaml").unwrap().not_applied.is_empty(), "Auto asks for nothing");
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
        p.context = Some(32768);
        p.parallel = Some(2);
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
    fn auto_context_says_who_sizes_it_instead_of_a_number() {
        let n = auto_context_note(EngineKind::LlamaCpp, Some(21_400_000_000));
        assert!(n.starts_with("Context is Auto: llama.cpp's --fit sizes it when the server starts"), "{n}");
        assert!(n.contains("not below 4096 tokens") && n.contains("The model alone needs about 21.4 GB."), "{n}");
        let o = auto_context_note(EngineKind::Ollama, None);
        assert!(o.contains("Ollama sizes it from the GPU's memory") && !o.contains("alone"), "{o}");
        assert!(!n.contains('\u{2014}') && !o.contains('\u{2014}'));
    }

    #[test]
    fn ollama_auto_keeps_its_own_context() {
        let p = auto(EngineKind::Ollama);
        let env = ollama_env(&p);
        assert!(!env.contains_key("OLLAMA_CONTEXT_LENGTH") && !env.contains_key("OLLAMA_NUM_PARALLEL"), "{env:?}");
        assert!(server_not_applied(&p).is_empty());
        let mut s = auto(EngineKind::Ollama);
        s.top_k = Some(20);
        s.top_p = Some(0.9);
        s.batch = Some(512);
        let n = server_not_applied(&s);
        assert_eq!(n.len(), 2, "{n:?}");
        assert!(n[0].starts_with("batch 512 (Ollama takes num_batch"));
        assert!(n[1].starts_with("top_k 20 (Ollama's OpenAI API ignores it"), "top_p goes with the request");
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
        let mut q = auto(EngineKind::LmStudio);
        q.batch = Some(1024);
        q.cpu_moe = Some(CpuMoe::All);
        q.draft_model = Some("C:/m/draft.gguf".into());
        let n = server_not_applied(&q);
        assert_eq!(n.len(), 3, "{n:?}");
        assert!(n[0].starts_with("MoE on CPU all"));
        assert!(n[1].contains("Reload with this profile sets it as the eval batch size"));
        assert!(n[2].starts_with("draft model draft.gguf"), "file names only, never the full path: {}", n[2]);
    }

    #[test]
    fn llama_cpp_and_strata_name_what_they_skip() {
        let mut l = auto(EngineKind::LlamaCpp);
        assert!(server_not_applied(&l).is_empty());
        l.experts = Some(4);
        assert!(server_not_applied(&l)[0].contains("--override-kv"));
        let mut st = auto(EngineKind::Strata);
        st.threads = Some(8);
        assert_eq!(server_not_applied(&st), vec!["threads 8 (Strata takes its settings from the run config)"]);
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
        bad.parallel = Some(0);
        assert!(launch_args(EngineKind::KoboldCpp, &bad, "m").is_err());
        assert!(uses_launch_args(EngineKind::MlxLm));
        assert!(!uses_launch_args(EngineKind::LlamaCpp));
        assert_eq!(default_port(EngineKind::KoboldCpp), 5001);
        assert_eq!(default_port(EngineKind::MlxLm), 8090, "not llamafile's and llama-swap's 8080");
    }
}
