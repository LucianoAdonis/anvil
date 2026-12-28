//! Engine profiles: one named, human-editable TOML file per engine configuration.
//!
//! ```toml
//! name = "qwen36-32k-lmstudio"
//! engine = "lmstudio"
//! model = "qwen3.6-35b-a3b"
//! context = 32768          # per slot, or "auto" (the default: the engine sizes it)
//! parallel = 4             # or "auto"
//! gpu_layers = "auto"      # "auto", "max", "off", or a layer count
//! kv_cache = "q8_0"        # K cache, and V cache unless kv_cache_v says otherwise
//! flash_attention = true
//! thinking = "off"         # "off" (default), "on", or "default" (engine decides)
//! port = 1235             # own_server = true keeps a llama.cpp profile out of the router
//! temperature = 0.0
//! # Performance (each optional; unset means the engine's own default):
//! cpu_moe = 20             # MoE expert weights of the first 20 layers on the CPU, or "all"
//! batch = 2048             # logical batch; ubatch = physical batch
//! threads = 8              # threads_batch for prompt processing
//! mlock = true             # keep the model in RAM; no_mmap = true reads it instead of mapping
//! draft_model = "C:/models/qwen3-0.6b-q8_0.gguf"   # speculative decoding; draft_max, draft_min
//! mmproj = "off"           # vision projector: a path, "off", or unset (a matching file is used)
//! top_k = 20               # samplers: top_k, top_p, min_p, repeat_penalty
//! args = ["--no-warmup"]   # raw arguments, added last and verbatim (llama.cpp, lms load)
//! [extra]                  # passed through to the engine verbatim ("" adds a bare switch)
//! "--top-nsigma" = 1.5
//! [env]                    # environment variables for the engine process
//! OLLAMA_NUM_PARALLEL = "4"
//! ```
//!
//! "Auto" emits no flag at all, so the engine's own default decides. For llama.cpp that is
//! `--fit` (on by default since b8500, checked against llama.cpp master on 2026-12-06): it sizes
//! every setting the command line leaves unset (context down to 4096 tokens, GPU layers, slots)
//! to the free memory. A value Anvil sets explicitly is never adjusted by `--fit`.
//!
//! New profiles start at Auto, and Anvil writes Auto out as `"auto"`. A file from before 0.5.1
//! keeps what it said: explicit numbers stay, and a key it leaves out keeps that version's
//! default (8192 tokens, one slot, every layer on the GPU). `context = 0` reads as Auto.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::engines::flags::{flags_in, HelpFlags, LlamaNames, RENAMED};
use crate::engines::EngineKind;
use crate::Result;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    /// Sent as `reasoning_effort: "none"` and `enable_thinking: false`. The default for saved
    /// profiles: it made a real 20-page JSON extraction job 4.2 times faster (57 against 13.5
    /// minutes) at similar accuracy. Measured on the author's RTX 5090 PC (LM Studio, Qwen3.6 35B
    /// A3B), 2026-11-28, n=1 job each way (local-llm-benchmarks, results/2026-11-28).
    #[default]
    Off,
    On,
    /// Leave it to the engine and the model. Quick launches use this.
    Default,
}

/// GPU offload: `"auto"` (the default: the engine decides), `"max"`, `"off"`, or a number of
/// layers. Serialized exactly that way in TOML.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum GpuLayers {
    #[default]
    Auto,
    Max,
    Off,
    Count(u32),
}

impl Serialize for GpuLayers {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            GpuLayers::Auto => s.serialize_str("auto"),
            GpuLayers::Max => s.serialize_str("max"),
            GpuLayers::Off => s.serialize_str("off"),
            GpuLayers::Count(n) => s.serialize_u32(*n),
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawValue {
    S(String),
    N(i64),
}

impl RawValue {
    fn shown(self) -> String {
        match self {
            RawValue::S(s) => s,
            RawValue::N(n) => n.to_string(),
        }
    }
}

impl<'de> Deserialize<'de> for GpuLayers {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        match RawValue::deserialize(d)? {
            RawValue::S(s) if s.eq_ignore_ascii_case("auto") => Ok(GpuLayers::Auto),
            RawValue::S(s) if s.eq_ignore_ascii_case("max") || s.eq_ignore_ascii_case("all") => Ok(GpuLayers::Max),
            RawValue::S(s) if s.eq_ignore_ascii_case("off") => Ok(GpuLayers::Off),
            RawValue::N(n) if (0..=u32::MAX as i64).contains(&n) => Ok(GpuLayers::Count(n as u32)),
            other => Err(serde::de::Error::custom(format!("gpu_layers must be \"auto\", \"max\", \"off\" or a layer count, got {:?}", other.shown()))),
        }
    }
}

/// Mixture of Experts weights kept on the CPU: all of them, or those of the first N layers.
/// TOML: `cpu_moe = "all"` or `cpu_moe = 20`.
#[derive(Clone, Debug, PartialEq)]
pub enum CpuMoe {
    All,
    Layers(u32),
}

impl Serialize for CpuMoe {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            CpuMoe::All => s.serialize_str("all"),
            CpuMoe::Layers(n) => s.serialize_u32(*n),
        }
    }
}

impl<'de> Deserialize<'de> for CpuMoe {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        match RawValue::deserialize(d)? {
            RawValue::S(s) if s.eq_ignore_ascii_case("all") => Ok(CpuMoe::All),
            RawValue::N(n) if (0..=u32::MAX as i64).contains(&n) => Ok(CpuMoe::Layers(n as u32)),
            other => Err(serde::de::Error::custom(format!("cpu_moe must be \"all\" or a layer count, got {:?}", other.shown()))),
        }
    }
}

/// `context` and `parallel`: `"auto"` or a number, always written out (Auto as `"auto"`), so a
/// missing key can keep the meaning it had before 0.5.1 (see `legacy_context`). `0` and a JSON
/// `null` read as Auto: before Auto existed, a context of 0 meant the engine decides (`-c 0` is
/// the model's own context in llama.cpp, and Ollama got no context variable).
mod auto_number {
    use super::RawValue;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer, T: Copy + Into<u64>>(v: &Option<T>, s: S) -> Result<S::Ok, S::Error> {
        match v {
            Some(n) => s.serialize_u64((*n).into()),
            None => s.serialize_str("auto"),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>, T: TryFrom<u64>>(d: D) -> Result<Option<T>, D::Error> {
        let Some(raw) = Option::<RawValue>::deserialize(d)? else {
            return Ok(None);
        };
        let n = match raw {
            RawValue::S(s) if s.trim().eq_ignore_ascii_case("auto") => return Ok(None),
            RawValue::S(s) => s.trim().parse::<i64>().map_err(|_| serde::de::Error::custom(format!("expected \"auto\" or a number, got {s:?}")))?,
            RawValue::N(n) => n,
        };
        if n == 0 {
            return Ok(None);
        }
        u64::try_from(n).ok().and_then(|n| T::try_from(n).ok()).map(Some).ok_or_else(|| serde::de::Error::custom(format!("expected \"auto\" or a positive number, got {n}")))
    }
}

/// What a missing `context` meant before 0.5.1: 8192 tokens. Anvil has always written the key,
/// so only a hand-written file can lack it, and it keeps running with the settings it had.
fn legacy_context() -> Option<u64> {
    Some(8192)
}

/// What a missing `parallel` meant before 0.5.1: one slot.
fn legacy_parallel() -> Option<u32> {
    Some(1)
}

/// What a missing `gpu_layers` meant before 0.5.1: every layer on the GPU.
fn legacy_gpu_layers() -> GpuLayers {
    GpuLayers::Max
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Profile {
    pub name: String,
    pub engine: EngineKind,
    /// The engine's model id (LM Studio key, Ollama tag) or a GGUF path for llama.cpp.
    pub model: String,
    /// Context per slot, in tokens. `None` is Auto: no flag, the engine sizes it.
    #[serde(default = "legacy_context", with = "auto_number")]
    pub context: Option<u64>,
    /// Parallel slots. `None` is Auto: no flag (llama.cpp then runs 4 slots sharing one cache).
    #[serde(default = "legacy_parallel", with = "auto_number")]
    pub parallel: Option<u32>,
    #[serde(default = "legacy_gpu_layers")]
    pub gpu_layers: GpuLayers,
    /// KV cache type: the K cache, and the V cache unless `kv_cache_v` is set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_cache: Option<String>,
    /// A different type for the V cache.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_cache_v: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<bool>,
    #[serde(default)]
    pub thinking: Thinking,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    /// Mixture of Experts weights on the CPU (`--cpu-moe`, `--n-cpu-moe N`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_moe: Option<CpuMoe>,
    /// Experts used per token in a MoE model (LM Studio, KoboldCpp).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub experts: Option<u32>,
    /// Logical batch size for prompt processing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch: Option<u32>,
    /// Physical batch size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ubatch: Option<u32>,
    /// CPU threads for generation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads: Option<u32>,
    /// CPU threads for prompt processing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads_batch: Option<u32>,
    /// Keep the model in RAM (no swapping out).
    #[serde(default, skip_serializing_if = "is_false")]
    pub mlock: bool,
    /// Read the model into memory instead of memory-mapping the file.
    #[serde(default, skip_serializing_if = "is_false")]
    pub no_mmap: bool,
    /// Draft model for speculative decoding: a GGUF path (llama.cpp, KoboldCpp, llamafile) or a
    /// model id (MLX-LM).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_model: Option<String>,
    /// Most tokens drafted per step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_max: Option<u32>,
    /// Fewest draft tokens worth checking.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_min: Option<u32>,
    /// llama.cpp `--spec-type`: how it drafts, as the build's help lists (`ngram-mod` needs no
    /// draft model; `draft-mtp` uses the model's own MTP head).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spec_type: Option<String>,
    /// llama.cpp `--moe-cache-mib`: GPU memory for a cache of experts kept on the CPU (with
    /// MoE on CPU).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moe_cache_mib: Option<u32>,
    /// llama.cpp `--cache-ram`: MiB of host RAM for prompt caches (its default is 8192).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_ram_mib: Option<u32>,
    /// Free memory llama.cpp's `--fit` leaves on each GPU, in MiB (its default is 1024).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit_target: Option<u32>,
    /// Share of the model per GPU, like `3,1`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tensor_split: Option<String>,
    /// The GPU for the model with one GPU, or for intermediate results with several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main_gpu: Option<u32>,
    /// Vision projector: a GGUF path, `"off"`, or unset (Anvil uses a matching `mmproj*.gguf`
    /// beside the model when it starts it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mmproj: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_p: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_penalty: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, toml::Value>,
    /// Raw arguments appended last, exactly as written (llama.cpp and `lms load`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    /// Environment variables set for the engine process Anvil starts.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    /// llama.cpp: start this profile on a server of its own instead of loading it into the
    /// llama.cpp router (`engines::router`), for example to keep it on a port of its own.
    #[serde(default, skip_serializing_if = "is_false")]
    pub own_server: bool,
    /// Lets `env` set variables that change which code the engine loads (`PATH`,
    /// `LD_LIBRARY_PATH`, ...; see [`loader_env_var`]), for a build that needs its own libraries.
    /// Set only by the user in the editor: imports and presets clear it ([`Profile::imported`]).
    #[serde(default, skip_serializing_if = "is_false")]
    pub allow_loader_env: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl Default for Profile {
    /// A new profile: Auto sizing, thinking off, nothing else set.
    fn default() -> Self {
        Profile {
            name: String::new(),
            engine: EngineKind::LlamaCpp,
            model: String::new(),
            context: None,
            parallel: None,
            gpu_layers: GpuLayers::Auto,
            kv_cache: None,
            kv_cache_v: None,
            flash_attention: None,
            thinking: Thinking::Off,
            port: None,
            temperature: None,
            cpu_moe: None,
            experts: None,
            batch: None,
            ubatch: None,
            threads: None,
            threads_batch: None,
            mlock: false,
            no_mmap: false,
            draft_model: None,
            draft_max: None,
            draft_min: None,
            spec_type: None,
            moe_cache_mib: None,
            cache_ram_mib: None,
            fit_target: None,
            tensor_split: None,
            main_gpu: None,
            mmproj: None,
            top_k: None,
            top_p: None,
            min_p: None,
            repeat_penalty: None,
            extra: BTreeMap::new(),
            args: Vec::new(),
            env: BTreeMap::new(),
            own_server: false,
            allow_loader_env: false,
        }
    }
}

/// KV cache types current llama.cpp takes (`common/arg.cpp`, checked 2026-12-15). A build's own
/// list comes from its `-ctk` help (`HelpFlags::cache_types`); the preview warns about a type the
/// installed build does not list.
pub const KV_CACHE_TYPES: &[&str] = &["f32", "f16", "bf16", "f8_e4m3", "q8_0", "q5_1", "q5_0", "q4_1", "q4_0", "iq4_nl"];

/// Whether a KV cache type is quantized (needs flash attention for the V cache in llama.cpp).
pub fn kv_is_quantized(kv: &str) -> bool {
    let k = kv.to_ascii_lowercase();
    k.starts_with('q') || k.starts_with("iq")
}

/// The vision projector choice of a profile.
#[derive(Clone, Debug, PartialEq)]
pub enum Mmproj<'a> {
    /// Unset (or "auto"): a matching file beside the model is used when one is found.
    Auto,
    /// "off" or "none": never.
    Off,
    File(&'a str),
}

impl Profile {
    pub fn from_toml(text: &str) -> Result<Profile> {
        Ok(toml::from_str(crate::store::strip_bom(text))?)
    }

    pub fn to_toml(&self) -> Result<String> {
        Ok(toml::to_string_pretty(self)?)
    }

    /// Problems that would stop the profile from working, as user-facing sentences. Empty = valid.
    /// Checks, in this order:
    /// - name: non-empty, only ASCII letters, digits, `-`, `_`, `.` -> "name may only contain letters, digits, '-', '_' and '.'"
    ///   (an empty name gives "name is required" instead)
    /// - model: non-empty after trimming -> "model is required"
    /// - context, when set: 512..=2_097_152 -> "context must be Auto or between 512 and 2097152 tokens"
    /// - parallel, when set: 1..=64 -> "parallel must be Auto or between 1 and 64"
    /// - kv_cache and kv_cache_v, when set: one of `KV_CACHE_TYPES` (case-insensitive) -> "unknown kv_cache type '<value>'"
    /// - port, when set: not 0 -> "port must not be 0"
    /// - temperature, when set: 0.0..=2.0 -> "temperature must be between 0 and 2"
    /// - then the performance fields and samplers, each with its range in the sentence
    /// This profile as it may come in from outside (an import, a preset): never with
    /// `allow_loader_env`, which only the user turns on, in the editor.
    pub fn imported(&self) -> Profile {
        Profile { allow_loader_env: false, ..self.clone() }
    }

    pub fn validate(&self) -> Vec<String> {
        let mut errors = Vec::new();

        if self.name.is_empty() {
            errors.push("name is required".into());
        } else if !self.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
            errors.push("name may only contain letters, digits, '-', '_' and '.'".into());
        } else if is_windows_reserved(&self.name) {
            errors.push(format!("'{}' is a device name on Windows and cannot be a file name; pick another name", self.name));
        } else if self.name.ends_with('.') {
            errors.push("name must not end with '.' (Windows drops it from file names)".into());
        } else if is_quick_run_key(&self.name) && !is_quick_launch(&self.name) {
            // `<engine>-quick` itself is the quick launch's own profile.
            errors.push("names that start with '<engine>-quick-' are kept for quick launches".into());
        }

        if self.model.trim().is_empty() {
            errors.push("model is required".into());
        }

        if self.context.is_some_and(|c| !(512..=2_097_152).contains(&c)) {
            errors.push("context must be Auto or between 512 and 2097152 tokens".into());
        }

        if self.parallel.is_some_and(|p| !(1..=64).contains(&p)) {
            errors.push("parallel must be Auto or between 1 and 64".into());
        }

        for (field, value) in [("kv_cache", &self.kv_cache), ("kv_cache_v", &self.kv_cache_v)] {
            if let Some(kv) = value {
                if !KV_CACHE_TYPES.iter().any(|t| t.eq_ignore_ascii_case(kv)) {
                    errors.push(format!("unknown {field} type '{kv}'"));
                }
            }
        }

        if self.port == Some(0) {
            errors.push("port must not be 0".into());
        }

        if let Some(temp) = self.temperature {
            if !(0.0..=2.0).contains(&temp) {
                errors.push("temperature must be between 0 and 2".into());
            }
        }

        let mut range = |value: Option<u32>, lo: u32, hi: u32, sentence: &str| {
            if value.is_some_and(|v| !(lo..=hi).contains(&v)) {
                errors.push(sentence.to_string());
            }
        };
        if let Some(CpuMoe::Layers(n)) = self.cpu_moe {
            range(Some(n), 1, 999, "MoE layers on the CPU must be \"all\" or between 1 and 999");
        }
        range(self.experts, 1, 256, "experts per token must be between 1 and 256");
        range(self.batch, 16, 65_536, "batch must be between 16 and 65536 tokens");
        range(self.ubatch, 16, 65_536, "ubatch must be between 16 and 65536 tokens");
        range(self.threads, 1, 1024, "threads must be between 1 and 1024");
        range(self.threads_batch, 1, 1024, "batch threads must be between 1 and 1024");
        range(self.draft_max, 1, 256, "draft max must be between 1 and 256 tokens");
        range(self.draft_min, 0, 256, "draft min must be between 0 and 256 tokens");
        range(self.fit_target, 0, 1_048_576, "fit target must be between 0 and 1048576 MiB");
        range(self.main_gpu, 0, 63, "main GPU must be between 0 and 63");
        range(self.top_k, 0, 1000, "top_k must be between 0 and 1000");
        if let (Some(min), Some(max)) = (self.draft_min, self.draft_max) {
            if min > max {
                errors.push("draft min must not be larger than draft max".into());
            }
        }
        if self.draft_model.as_deref().is_some_and(|m| m.trim().is_empty()) {
            errors.push("draft model must not be empty; clear the field to turn speculative decoding off".into());
        }
        if let Some(ts) = &self.tensor_split {
            if parse_tensor_split(ts).is_none() {
                errors.push("tensor split must be numbers separated by commas, like 3,1".into());
            }
        }
        for (name, value, hi) in [("top_p", self.top_p, 1.0), ("min_p", self.min_p, 1.0), ("repeat penalty", self.repeat_penalty, 2.0)] {
            if value.is_some_and(|v| !(0.0..=hi).contains(&v)) {
                errors.push(format!("{name} must be between 0 and {hi}"));
            }
        }

        for key in self.env.keys() {
            if !valid_env_name(key) {
                errors.push(format!("environment variable name '{key}' may only contain letters, digits and '_', and must not start with a digit"));
            } else if loader_env_var(key) && !self.allow_loader_env {
                errors.push(format!(
                    "environment variable '{key}' changes which code the engine loads, so Anvil does not set it unless the profile allows it (Advanced: \"Allow PATH and library variables\")"
                ));
            }
        }
        if let Some(host) = network_host(&self.args) {
            errors.push(format!(
                "--host {host} would make the server listen on the network without a key; add --api-key or --api-key-file to the raw arguments to allow it"
            ));
        }
        let texts = self.draft_model.iter().chain(self.mmproj.iter()).chain(self.tensor_split.iter());
        if self.env.values().chain(self.args.iter()).chain(texts).any(|v| v.contains('\0')) {
            errors.push("arguments and environment values must not contain a NUL character".into());
        }

        errors
    }

    /// Context to allocate in total: `context * parallel`, or the context alone when the slots
    /// are Auto (llama.cpp's automatic slots share one cache, so one request can still use all
    /// of it). `None` when the context is Auto.
    pub fn total_context(&self) -> Option<u64> {
        let c = self.context?;
        Some(match self.parallel {
            Some(p) => c.saturating_mul(p as u64),
            None => c,
        })
    }

    /// The V cache type: `kv_cache_v`, else `kv_cache`.
    pub fn kv_v(&self) -> Option<&str> {
        self.kv_cache_v.as_deref().or(self.kv_cache.as_deref())
    }

    /// The vision projector choice.
    pub fn mmproj_choice(&self) -> Mmproj<'_> {
        match self.mmproj.as_deref().map(str::trim) {
            None | Some("") => Mmproj::Auto,
            Some(m) if m.eq_ignore_ascii_case("auto") => Mmproj::Auto,
            Some(m) if m.eq_ignore_ascii_case("off") || m.eq_ignore_ascii_case("none") => Mmproj::Off,
            Some(m) => Mmproj::File(m),
        }
    }

    /// The draft model, when one is set.
    pub fn draft(&self) -> Option<&str> {
        self.draft_model.as_deref().map(str::trim).filter(|m| !m.is_empty())
    }

    /// Arguments for `llama-server` with the current llama.cpp spellings. See `llama_server_args_with`.
    pub fn llama_server_args(&self, model_path: &str) -> Vec<String> {
        self.llama_server_args_with(model_path, LlamaNames::CURRENT)
    }

    /// Arguments for `llama-server`, spelled the way the build takes them (`names`), in order:
    /// `-m <model_path>`, `-c <total_context>` unless the context is Auto, `-np <parallel>`
    /// unless it is Auto, `-ngl <all|0|n>` unless GPU layers are Auto, `--host 127.0.0.1
    /// --port <port or the engine's default start port>`, `-lv 4` for builds that print their load details only at that log
    /// level (`LlamaNames::trace_log`), `-fa on|off`, `-ctk <k> -ctv <v>`, the performance fields
    /// (`--cpu-moe` or `--n-cpu-moe`, `--batch-size`, `--ubatch-size`, `--threads`,
    /// `--threads-batch`, `--load-mode` or `--mlock`/`--no-mmap`, `--fit-target`,
    /// `--tensor-split`, `--main-gpu`, `--mmproj`, the draft model and its limits), `--jinja`,
    /// `--reasoning off` when thinking is Off (`--reasoning-budget 0` on builds without it), the samplers (`--temp`, `--top-k`, `--top-p`,
    /// `--min-p`, `--repeat-penalty`), then each `[extra]` entry in key order and the raw args.
    /// Unset fields add nothing.
    pub fn llama_server_args_with(&self, model_path: &str, names: LlamaNames) -> Vec<String> {
        let mut args: Vec<String> = vec!["-m".into(), model_path.into()];
        let mut push = |a: &[&str]| args.extend(a.iter().map(|s| s.to_string()));
        if let Some(total) = self.total_context() {
            push(&["-c", &total.to_string()]);
        }
        if let Some(p) = self.parallel {
            push(&["-np", &p.to_string()]);
        }
        match &self.gpu_layers {
            GpuLayers::Auto => {}
            GpuLayers::Max => push(&["-ngl", "all"]),
            GpuLayers::Off => push(&["-ngl", "0"]),
            GpuLayers::Count(n) => push(&["-ngl", &n.to_string()]),
        }
        // No port set: the one a start picks first (9931 for llama-server, the start guard moves
        // on when it is taken), so the preview matches what runs.
        let port = self.port.unwrap_or_else(|| crate::engines::start_guard::default_start_port(self.engine));
        push(&["--host", "127.0.0.1", "--port", &port.to_string()]);
        if names.trace_log {
            // The level that prints what the load and --fit chose ("What the engine applied").
            push(&["-lv", "4"]);
        }
        if let Some(fa) = self.flash_attention {
            push(&["-fa", if fa { "on" } else { "off" }]);
        }
        if let Some(kv) = &self.kv_cache {
            push(&["-ctk", kv]);
        }
        if let Some(kv) = self.kv_v() {
            push(&["-ctv", kv]);
        }
        match self.cpu_moe {
            Some(CpuMoe::All) => push(&["--cpu-moe"]),
            Some(CpuMoe::Layers(n)) => push(&["--n-cpu-moe", &n.to_string()]),
            None => {}
        }
        for (flag, value) in [("--batch-size", self.batch), ("--ubatch-size", self.ubatch), ("--threads", self.threads), ("--threads-batch", self.threads_batch)] {
            if let Some(v) = value {
                push(&[flag, &v.to_string()]);
            }
        }
        if names.load_mode {
            // Old meaning kept: --mlock locked a memory-mapped model, --no-mmap read it instead.
            match (self.mlock, self.no_mmap) {
                (true, false) => push(&["--load-mode", "mmap+mlock"]),
                (true, true) => push(&["--load-mode", "mlock"]),
                (false, true) => push(&["--load-mode", "none"]),
                (false, false) => {}
            }
        } else {
            if self.mlock {
                push(&["--mlock"]);
            }
            if self.no_mmap {
                push(&["--no-mmap"]);
            }
        }
        if let Some(t) = self.fit_target {
            push(&["--fit-target", &t.to_string()]);
        }
        if let Some(ts) = &self.tensor_split {
            push(&["--tensor-split", ts.trim()]);
        }
        if let Some(g) = self.main_gpu {
            push(&["--main-gpu", &g.to_string()]);
        }
        if let Mmproj::File(f) = self.mmproj_choice() {
            push(&["--mmproj", f]);
        }
        // MTP drafting (`--spec-type draft-mtp`) takes the same draft limits as a draft model.
        let mtp_spec = self.spec_type.as_deref().is_some_and(|t| t.split(',').any(|x| x.trim() == "draft-mtp"));
        if let Some(d) = self.draft() {
            push(&[if names.spec_draft { "--spec-draft-model" } else { "--model-draft" }, d]);
        }
        if self.draft().is_some() || mtp_spec {
            if let Some(n) = self.draft_max {
                push(&[if names.spec_draft { "--spec-draft-n-max" } else { "--draft-max" }, &n.to_string()]);
            }
            if let Some(n) = self.draft_min {
                push(&[if names.spec_draft { "--spec-draft-n-min" } else { "--draft-min" }, &n.to_string()]);
            }
        }
        if let Some(t) = self.spec_type.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            push(&["--spec-type", t]);
        }
        if let Some(n) = self.moe_cache_mib {
            push(&["--moe-cache-mib", &n.to_string()]);
        }
        if let Some(n) = self.cache_ram_mib {
            push(&["--cache-ram", &n.to_string()]);
        }
        push(&["--jinja"]);
        if matches!(self.thinking, Thinking::Off) {
            // `--reasoning off` leaves a client free to ask for thinking per request; builds
            // without it get the old `--reasoning-budget 0`.
            push(if names.reasoning_switch { &["--reasoning", "off"] } else { &["--reasoning-budget", "0"] });
        }
        args.extend(self.sampler_args("--temp"));
        args.extend(self.extra_args());
        args.extend(self.args.iter().cloned());
        args
    }

    /// Sampler flags shared by llama.cpp, llamafile and MLX-LM (`temp_flag` is `--temp`):
    /// `--temp`, `--top-k`, `--top-p`, `--min-p`, then `--repeat-penalty`, each when set.
    pub fn sampler_args(&self, temp_flag: &str) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(t) = self.temperature {
            out.extend([temp_flag.to_string(), t.to_string()]);
        }
        if let Some(k) = self.top_k {
            out.extend(["--top-k".to_string(), k.to_string()]);
        }
        for (flag, v) in [("--top-p", self.top_p), ("--min-p", self.min_p), ("--repeat-penalty", self.repeat_penalty)] {
            if let Some(v) = v {
                out.extend([flag.to_string(), v.to_string()]);
            }
        }
        out
    }

    /// The `[extra]` table as command-line arguments, in key order: a key is used as given if it
    /// starts with `-`, otherwise prefixed with `--`; boolean true and an empty string add only
    /// the flag (a bare switch), false adds nothing; strings are passed as-is; other values use
    /// their TOML display (`20`, `0.5`).
    pub fn extra_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        for (key, value) in &self.extra {
            let arg_name = if key.starts_with('-') { key.clone() } else { format!("--{key}") };
            match value {
                toml::Value::Boolean(true) => args.push(arg_name),
                toml::Value::Boolean(false) => {}
                toml::Value::String(s) if s.is_empty() => args.push(arg_name),
                toml::Value::String(s) => args.extend([arg_name, s.clone()]),
                other => args.extend([arg_name, other.to_string()]),
            }
        }
        args
    }

    /// Arguments for `lms` (after the program name), in this exact order:
    /// `load <model>`, `--context-length <total_context>` unless the context is Auto,
    /// `--parallel <parallel>` unless it is Auto, `--gpu max|off` (omitted for Auto, where LM
    /// Studio chooses, and for a layer count: lms takes a ratio), `--identifier <name>`, `-y`,
    /// then the raw arguments. Flags checked against lmstudio.ai/docs/cli/local-models/load on
    /// 2026-12-05 (`--parallel` and `-y` come from `lms load --help`).
    pub fn lms_load_args(&self) -> Vec<String> {
        let mut args: Vec<String> = vec!["load".into(), self.model.clone()];
        if let Some(total) = self.total_context() {
            args.extend(["--context-length".into(), total.to_string()]);
        }
        if let Some(p) = self.parallel {
            args.extend(["--parallel".into(), p.to_string()]);
        }
        match &self.gpu_layers {
            GpuLayers::Max => args.extend(["--gpu".into(), "max".into()]),
            GpuLayers::Off => args.extend(["--gpu".into(), "off".into()]),
            GpuLayers::Auto | GpuLayers::Count(_) => {}
        }
        // A quick launch has no profile name worth showing: without `--identifier`, LM Studio
        // lists the model under its own key instead of "lmstudio-quick".
        if !is_quick_launch(&self.name) {
            args.extend(["--identifier".into(), self.name.clone()]);
        }
        args.push("-y".into());
        args.extend(self.args.iter().cloned());
        args
    }

    /// Extra JSON fields merged into every chat request made with this profile:
    /// Off -> `{"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}}`;
    /// On -> `{"chat_template_kwargs":{"enable_thinking":true}}`; Default -> `{}`.
    /// Plus each sampler that is set: `temperature`, `top_k`, `top_p`, `min_p` and
    /// `repeat_penalty` (`repetition_penalty` for MLX-LM, the name its server reads).
    pub fn request_overrides(&self) -> serde_json::Value {
        let mut obj = serde_json::Map::new();

        match self.thinking {
            Thinking::Off => {
                obj.insert("reasoning_effort".into(), "none".into());
                obj.insert("chat_template_kwargs".into(), serde_json::json!({"enable_thinking": false}));
            }
            Thinking::On => {
                obj.insert("chat_template_kwargs".into(), serde_json::json!({"enable_thinking": true}));
            }
            Thinking::Default => {}
        }

        if let Some(temp) = self.temperature {
            obj.insert("temperature".into(), temp.into());
        }
        if let Some(k) = self.top_k {
            obj.insert("top_k".into(), k.into());
        }
        if let Some(p) = self.top_p {
            obj.insert("top_p".into(), p.into());
        }
        if let Some(p) = self.min_p {
            obj.insert("min_p".into(), p.into());
        }
        if let Some(r) = self.repeat_penalty {
            let key = if self.engine == EngineKind::MlxLm { "repetition_penalty" } else { "repeat_penalty" };
            obj.insert(key.into(), r.into());
        }

        serde_json::Value::Object(obj)
    }
}

/// `3,1` or `0.6, 0.4` as numbers; `None` when any part is not a non-negative number.
pub fn parse_tensor_split(text: &str) -> Option<Vec<f64>> {
    let parts: Vec<&str> = text.split([',', '/']).map(str::trim).collect();
    if parts.is_empty() || parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    parts.iter().map(|p| p.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0)).collect()
}

/// Environment variable names Anvil accepts: ASCII letters, digits and `_`, not starting with a digit.
/// Variables that make a process load other code (a library, an interpreter start-up file or
/// module path). A shared profile could otherwise run code inside the engine. Compared without
/// case, as Windows does.
pub fn loader_env_var(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    n == "PATH"
        || n.starts_with("LD_")
        || n.starts_with("DYLD_")
        || n.starts_with("PYTHON")
        || n.starts_with("PERL5")
        || n.starts_with("PERLLIB")
        || n.starts_with("RUBY")
        || n.starts_with("NODE_")
        || n.ends_with("_PRELOAD")
        || n == "BASH_ENV"
        || n == "ENV"
}

/// The value of a raw `--host` that is not a loopback address, when the raw arguments carry no
/// `--api-key` / `--api-key-file` (a later `--host` wins over the `127.0.0.1` Anvil writes).
pub fn network_host(args: &[String]) -> Option<String> {
    let mut host = None;
    let mut keyed = false;
    let mut it = args.iter().peekable();
    while let Some(a) = it.next() {
        if a == "--api-key" || a == "--api-key-file" || a.starts_with("--api-key=") || a.starts_with("--api-key-file=") {
            keyed = true;
        } else if let Some(v) = a.strip_prefix("--host=") {
            host = Some(v.to_string());
        } else if a == "--host" {
            host = it.peek().map(|v| v.to_string());
        }
    }
    let host = host?;
    let h = host.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    let loopback = h == "localhost" || h == "::1" || h.starts_with("127.") || h.ends_with(".sock");
    (!loopback && !keyed).then_some(host)
}

pub fn valid_env_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Split a command line the way a POSIX shell would for plain words: whitespace separates
/// arguments, single quotes keep everything literal, double quotes keep spaces and allow `\"`
/// and `\\`, and a backslash outside quotes escapes a space, a quote or another backslash.
/// Backslashes before any other character are kept, so `C:\models\a.gguf` survives unquoted.
/// Errors are short sentences ("unclosed double quote").
pub fn split_args(text: &str) -> std::result::Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('\'') => break,
                        Some(ch) => cur.push(ch),
                        None => return Err("unclosed single quote".into()),
                    }
                }
            }
            '"' => {
                in_word = true;
                loop {
                    match chars.next() {
                        Some('"') => break,
                        Some('\\') if matches!(chars.peek(), Some('"') | Some('\\')) => cur.push(chars.next().unwrap_or('\\')),
                        Some(ch) => cur.push(ch),
                        None => return Err("unclosed double quote".into()),
                    }
                }
            }
            '\\' => {
                in_word = true;
                match chars.peek() {
                    Some(&n) if n.is_whitespace() || n == '"' || n == '\'' || n == '\\' => {
                        cur.push(n);
                        chars.next();
                    }
                    _ => cur.push('\\'),
                }
            }
            c if c.is_whitespace() => {
                if in_word {
                    out.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            c => {
                in_word = true;
                cur.push(c);
            }
        }
    }
    if in_word {
        out.push(cur);
    }
    Ok(out)
}

/// One argument quoted for display, so the preview line can be pasted back into `split_args` or
/// a shell. Plain words stay as they are; anything else is wrapped in double quotes, where a
/// backslash is doubled only if it would otherwise escape what follows (`C:\a b` stays readable).
pub fn quote_arg(arg: &str) -> String {
    if !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=,+@%".contains(c)) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut chars = arg.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' || (c == '\\' && matches!(chars.peek(), None | Some('"' | '\\'))) {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// Every spelling of the flags Anvil builds from a profile's fields, per engine, with the field
/// they come from. A raw or `[extra]` argument in the same group as a flag Anvil already put on
/// the command line is a repeat.
/// How many llama-server settings Anvil sets from a profile's fields, each counted once in any
/// spelling (`-c` or `--ctx-size`, `--load-mode` or the old `--mlock`). Every other flag goes in
/// as a raw argument or an `[extra]` flag.
pub fn llama_server_builtin_flags() -> usize {
    managed_flags(EngineKind::LlamaCpp).len()
}

pub(crate) fn managed_flags(engine: EngineKind) -> &'static [(&'static [&'static str], &'static str)] {
    match engine {
        EngineKind::LlamaCpp | EngineKind::Llamafile => &[
            (&["-m", "--model"], "model"),
            (&["-c", "--ctx-size"], "context"),
            (&["-np", "--parallel"], "parallel"),
            (&["-ngl", "--gpu-layers", "--n-gpu-layers"], "GPU layers"),
            (&["--host"], "host"),
            (&["--port"], "port"),
            (&["-lv", "--verbosity", "--log-verbosity", "-v", "--verbose", "--log-verbose"], "log level"),
            (&["-fa", "--flash-attn"], "flash attention"),
            (&["-ctk", "--cache-type-k"], "KV cache"),
            (&["-ctv", "--cache-type-v"], "KV cache"),
            (&["-cmoe", "--cpu-moe", "-ncmoe", "--n-cpu-moe"], "MoE on CPU"),
            (&["-b", "--batch-size"], "batch"),
            (&["-ub", "--ubatch-size"], "ubatch"),
            (&["-t", "--threads"], "threads"),
            (&["-tb", "--threads-batch"], "batch threads"),
            (&["-lm", "--load-mode", "--mlock", "--no-mmap", "--mmap"], "lock in RAM and memory map"),
            (&["-fitt", "--fit-target"], "fit target"),
            (&["-ts", "--tensor-split"], "tensor split"),
            (&["-mg", "--main-gpu"], "main GPU"),
            (&["-mm", "--mmproj"], "vision projector"),
            (&["--spec-draft-model", "-md", "--model-draft"], "draft model"),
            (&["--spec-draft-n-max", "--draft", "--draft-n", "--draft-max"], "draft max"),
            (&["--spec-draft-n-min", "--draft-min", "--draft-n-min"], "draft min"),
            (&["-rea", "--reasoning", "--reasoning-budget"], "thinking"),
            (&["--temp", "--temperature"], "temperature"),
            (&["--top-k"], "top_k"),
            (&["--top-p"], "top_p"),
            (&["--min-p"], "min_p"),
            (&["--repeat-penalty"], "repeat penalty"),
            (&["--spec-type"], "speculative type"),
            (&["--moe-cache-mib"], "MoE cache"),
            (&["--cache-ram"], "prompt cache RAM"),
        ],
        EngineKind::LmStudio => &[
            (&["-c", "--context-length"], "context"),
            (&["--parallel"], "parallel"),
            (&["--gpu"], "GPU layers"),
            (&["--identifier"], "name"),
        ],
        EngineKind::KoboldCpp => &[
            (&["--model"], "model"),
            (&["--contextsize", "--ctx-size", "-c"], "context"),
            (&["--gpulayers", "--gpu-layers", "--n-gpu-layers", "-ngl"], "GPU layers"),
            (&["--parallelrequests", "--continuous-batching", "--contbatch"], "parallel"),
            (&["--host"], "host"),
            (&["--port"], "port"),
            (&["--quantkv"], "KV cache"),
            (&["--noflashattention", "--no-flash-attn", "-nofa"], "flash attention"),
            (&["--jinjathink"], "thinking"),
            (&["--moecpu", "--n-cpu-moe", "-ncmoe"], "MoE on CPU"),
            (&["--moeexperts"], "experts"),
            (&["--batchsize", "--blasbatchsize", "--batch-size", "-b"], "batch"),
            (&["--threads", "-t"], "threads"),
            (&["--blasthreads", "--batchthreads", "--threadsbatch", "--threads-batch"], "batch threads"),
            (&["--usemlock", "--mlock"], "lock in RAM"),
            (&["--autofitpadding"], "fit target"),
            (&["--tensor_split", "--tensorsplit", "--tensor-split", "-ts"], "tensor split"),
            (&["--maingpu", "--main-gpu", "-mg"], "main GPU"),
            (&["--mmproj"], "vision projector"),
            (&["--draftmodel", "--model-draft", "-md"], "draft model"),
            (&["--draftamount", "--draft-max", "--draft-n", "--spec-draft-n-max"], "draft max"),
        ],
        EngineKind::MlxLm => &[
            (&["--model"], "model"),
            (&["--host"], "host"),
            (&["--port"], "port"),
            (&["--max-tokens"], "context"),
            (&["--decode-concurrency"], "parallel"),
            (&["--prefill-step-size"], "batch"),
            (&["--kv-bits"], "KV cache"),
            (&["--chat-template-args"], "thinking"),
            (&["--temp"], "temperature"),
            (&["--top-k"], "top_k"),
            (&["--top-p"], "top_p"),
            (&["--min-p"], "min_p"),
            (&["--draft-model"], "draft model"),
            (&["--num-draft-tokens"], "draft max"),
        ],
        _ => &[],
    }
}

/// The exact process Anvil would start for a profile: the live preview in the profile editor.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct CommandPreview {
    pub program: String,
    pub args: Vec<String>,
    /// Environment variables added to the engine process, in key order.
    pub env: Vec<(String, String)>,
    /// One pasteable line: `program arg arg`, quoted where needed.
    pub line: String,
    /// Things that work but may not do what was meant (a repeated managed flag, a flag the
    /// installed build does not know, an engine that ignores raw arguments).
    pub warnings: Vec<String>,
    /// Problems that stop the profile from saving (`Profile::validate`).
    pub errors: Vec<String>,
    /// Fields this engine takes no flag for, with where to set them instead.
    #[serde(default)]
    pub not_applied: Vec<String>,
    /// What the flags were checked against: "this llama-server build's --help", or `None` when
    /// no installed build was read (the current llama.cpp spellings are used then).
    #[serde(default)]
    pub checked_against: Option<String>,
    /// The vision projector the command passes (file name only): vision is on. `None` when it
    /// passes none.
    #[serde(default)]
    pub vision: Option<String>,
    /// LM Studio: how the load goes, in words. For a REST load (`line` is the request), the
    /// `lms load` line used instead when LM Studio is older than 0.4; for an `lms load`, why it
    /// is not the REST API.
    #[serde(default)]
    pub load_note: Option<String>,
}

/// The program name shown in previews when the engine is not installed yet.
pub fn default_program(engine: EngineKind) -> &'static str {
    match engine {
        EngineKind::LlamaCpp => "llama-server",
        EngineKind::LmStudio => "lms",
        EngineKind::Ollama => "ollama",
        EngineKind::Strata => "strata",
        EngineKind::KoboldCpp => "koboldcpp",
        EngineKind::Llamafile => "llamafile",
        EngineKind::MlxLm => "mlx_lm.server",
        EngineKind::LlamaSwap => "llama-swap",
        _ => "",
    }
}

impl Profile {
    /// The command Anvil would run for this profile with the current llama.cpp spellings. See
    /// `command_preview_with`.
    pub fn command_preview(&self, program: &str, model_path: Option<&str>) -> CommandPreview {
        self.command_preview_with(program, model_path, None)
    }

    /// The command Anvil would run for this profile. `program` is the resolved executable (or
    /// `default_program`), `model_path` the GGUF file (llama.cpp) or run config (Strata) when it
    /// differs from `model`, `help` the installed llama-server's flags when they could be read
    /// (spellings follow the build, and raw flags it does not know are warned about).
    pub fn command_preview_with(&self, program: &str, model_path: Option<&str>, help: Option<&HelpFlags>) -> CommandPreview {
        let help = help.filter(|h| !h.is_empty() && self.engine == EngineKind::LlamaCpp);
        let names = LlamaNames::from_help(help);
        let mut not_applied = crate::engines::launch::server_not_applied(self);
        let args: Vec<String> = match self.engine {
            EngineKind::LlamaCpp => self.llama_server_args_with(model_path.unwrap_or(&self.model), names),
            EngineKind::LmStudio => self.lms_load_args(),
            EngineKind::Ollama => vec!["serve".into()],
            EngineKind::Strata => {
                let parallel = self.parallel.filter(|p| *p > 1);
                crate::engines::strata::serve_args(model_path.unwrap_or(&self.model), self.port.unwrap_or(8080), parallel)
            }
            kind if crate::engines::launch::uses_launch_args(kind) => match crate::engines::launch::launch_args(kind, self, model_path.unwrap_or(&self.model)) {
                Ok(a) => {
                    not_applied.extend(a.not_applied.iter().cloned());
                    a.command_line()
                }
                Err(_) => vec![],
            },
            _ => vec![],
        };
        let warnings = self.preview_warnings(&args, help, names);
        let env_map = if self.engine == EngineKind::Ollama { crate::engines::launch::ollama_env(self) } else { self.env.clone() };
        let env: Vec<(String, String)> = env_map.into_iter().collect();
        let mut line = std::iter::once(quote_arg(program)).chain(args.iter().map(|a| quote_arg(a))).collect::<Vec<_>>().join(" ");
        let vision = match self.mmproj_choice() {
            Mmproj::File(f) if takes_mmproj(self.engine) => Some(crate::engines::effective::file_name(f)),
            _ => None,
        };
        let (mut program, mut args, mut load_note) = (program.to_string(), args, None);
        if self.engine == EngineKind::LmStudio && !self.model.trim().is_empty() {
            // A start loads through LM Studio's REST API or `lms load` (effective::lmstudio_load_via).
            match crate::engines::effective::lmstudio_load_via(self, args.clone()) {
                crate::engines::effective::LmStudioLoadVia::Rest { body, .. } => {
                    load_note = Some(format!("When LM Studio is older than 0.4 (no REST load), Anvil runs this instead: {line}"));
                    program = "POST".into();
                    args = vec!["/api/v1/models/load".into(), body.to_string()];
                    line = format!("POST /api/v1/models/load {body}");
                }
                crate::engines::effective::LmStudioLoadVia::Cli { reason, .. } => load_note = Some(format!("{reason}.")),
            }
        }
        CommandPreview {
            program,
            args,
            env,
            line,
            warnings,
            errors: self.validate(),
            not_applied,
            checked_against: help.map(|_| "this llama-server build's --help".to_string()),
            vision,
            load_note,
        }
    }

    /// Warnings for the preview: raw or `[extra]` flags that repeat a flag Anvil sets from a
    /// field (any spelling), flags the installed llama-server does not know or has removed, old
    /// spellings current llama.cpp refuses, drafting with expert weights in RAM, a quantized V
    /// cache with flash attention off, and raw arguments or variables an engine does not take.
    fn preview_warnings(&self, args: &[String], help: Option<&HelpFlags>, names: LlamaNames) -> Vec<String> {
        let mut warnings = Vec::new();
        let user: Vec<String> = flags_in(&self.extra_args().into_iter().chain(self.args.iter().cloned()).collect::<Vec<_>>());
        // Flags Anvil put on the command line from the profile's fields.
        let managed_count = args.len().saturating_sub(self.extra_args().len() + self.args.len());
        let ours = flags_in(&args[..managed_count]);
        let groups = managed_flags(self.engine);
        let mut seen = std::collections::BTreeSet::new();
        for flag in &user {
            if !seen.insert(flag.clone()) {
                continue;
            }
            let group = groups.iter().find(|(spellings, _)| spellings.contains(&flag.as_str()));
            let repeated = match group {
                Some((spellings, _)) => ours.iter().any(|o| spellings.contains(&o.as_str())),
                None => ours.contains(flag),
            };
            if repeated {
                let field = group.map(|(_, f)| *f).unwrap_or("profile");
                warnings.push(format!("{flag} is already set from the {field} field; the engine will likely use the last value"));
            }
            if matches!(self.engine, EngineKind::LlamaCpp) {
                match help {
                    Some(h) if h.removed.contains_key(flag) => {
                        let advice = &h.removed[flag];
                        let advice = if advice.is_empty() { String::new() } else { format!(" ({advice})") };
                        warnings.push(format!("{flag} was removed from this llama-server build{advice}; it would refuse to start"));
                    }
                    Some(h) if !h.flags.contains(flag) => {
                        // A renamed flag: name the spelling that replaced it when this build has it.
                        let renamed = RENAMED.iter().find(|(old, _)| old == flag).map(|(_, new)| *new).filter(|new| h.accepts(new.split(' ').next().unwrap_or(new)));
                        match renamed {
                            Some(new) => warnings.push(format!("{flag} is not a flag this llama-server build knows; it would refuse to start. It was renamed: use {new}")),
                            None => warnings.push(format!("{flag} is not a flag this llama-server build knows; it would refuse to start")),
                        }
                    }
                    Some(_) => {}
                    None => {
                        let current = names.spec_draft && names.load_mode;
                        if let Some((_, new)) = RENAMED.iter().find(|(old, _)| old == flag).filter(|_| current) {
                            warnings.push(format!("{flag} is an old spelling: current llama.cpp builds refuse it and take {new}"));
                        }
                    }
                }
            }
        }
        if let Some(h) = help.filter(|h| !h.cache_types.is_empty() && matches!(self.engine, EngineKind::LlamaCpp)) {
            for kv in [self.kv_cache.as_deref(), self.kv_v()].into_iter().flatten() {
                if !h.cache_types.iter().any(|t| t.eq_ignore_ascii_case(kv)) {
                    warnings.push(format!("KV cache type {kv} is not one this llama-server build lists ({}); it would refuse to start", h.cache_types.join(", ")));
                }
            }
        }
        if let Some(h) = help.filter(|_| matches!(self.engine, EngineKind::LlamaCpp)) {
            for (flag, set) in [("--spec-type", self.spec_type.is_some()), ("--moe-cache-mib", self.moe_cache_mib.is_some()), ("--cache-ram", self.cache_ram_mib.is_some())] {
                if set && !h.accepts(flag) {
                    warnings.push(format!("{flag} is not a flag this llama-server build knows; update llama.cpp or clear the field"));
                }
            }
        }
        if self.engine == EngineKind::LlamaCpp && drafts_with_experts_in_ram(args) {
            warnings.push(crate::optimize::SPLIT_DRAFT_WARNING.into());
        }
        let quantized_v = self.kv_v().filter(|v| kv_is_quantized(v));
        if let (Some(v), Some(false)) = (quantized_v, self.flash_attention) {
            match self.engine {
                EngineKind::LlamaCpp | EngineKind::Llamafile => warnings.push(format!(
                    "a quantized V cache ({v}) needs flash attention: with flash attention off llama.cpp refuses to start. Set flash attention to on or Auto, or use f16 for the V cache"
                )),
                EngineKind::KoboldCpp => warnings.push(format!("with flash attention off KoboldCpp quantizes only the K cache, not the V cache ({v})")),
                _ => {}
            }
        }
        if let (Some(b), Some(u)) = (self.batch, self.ubatch) {
            if u > b && matches!(self.engine, EngineKind::LlamaCpp | EngineKind::Llamafile) {
                warnings.push(format!("ubatch {u} is larger than batch {b}; llama.cpp uses {b} for both"));
            }
        }
        let takes_raw = matches!(self.engine, EngineKind::LlamaCpp | EngineKind::LmStudio) || crate::engines::launch::uses_launch_args(self.engine);
        if !self.args.is_empty() && !takes_raw {
            warnings.push(format!("{} does not take raw arguments from Anvil; use environment variables instead", self.engine.display_name()));
        }
        if self.engine == EngineKind::LmStudio && !self.env.is_empty() {
            warnings.push("LM Studio's server belongs to LM Studio; environment variables only reach the lms command".into());
        }
        warnings
    }
}

/// Whether a llama-server command line drafts with a model (its own MTP head counts, n-gram
/// drafting does not) while expert weights stay in RAM.
fn drafts_with_experts_in_ram(args: &[String]) -> bool {
    let flags = flags_in(args);
    let has = |names: &[&str]| flags.iter().any(|f| names.contains(&f.as_str()));
    let drafts = has(&["--spec-draft-model", "--model-draft", "-md"]) || args.windows(2).any(|w| w[0] == "--spec-type" && w[1].contains("draft-"));
    drafts && has(&["--cpu-moe", "-cmoe", "--n-cpu-moe", "-ncmoe"])
}

/// Engines that take a vision projector on the command line (`--mmproj`).
pub fn takes_mmproj(engine: EngineKind) -> bool {
    matches!(engine, EngineKind::LlamaCpp | EngineKind::Llamafile | EngineKind::KoboldCpp)
}

/// The full path of the projector that belongs to the GGUF at `model_path`, read from its folder
/// (`matching_mmproj`). `None` when `model_path` is not a file with a folder, or the folder
/// cannot be read or holds none.
pub fn mmproj_beside(model_path: &str) -> Option<String> {
    let path = std::path::Path::new(model_path);
    if !path.is_file() {
        return None;
    }
    let file = path.file_name()?.to_string_lossy().to_string();
    // A bare file name has no folder to look in (never the app's working directory).
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty())?;
    let siblings: Vec<String> = std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.path().is_file()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
    matching_mmproj(&file, &siblings).map(|m| dir.join(m).display().to_string())
}

impl Profile {
    /// The profile as Anvil starts it with the GGUF at `model_path` (the profile's own model when
    /// `None`): when the vision projector is Auto, the engine takes `--mmproj` and a matching
    /// `mmproj*.gguf` sits beside the model, that file is set, so a vision model starts with
    /// vision on. Anything else is returned unchanged. Anvil keeps the profile itself as written
    /// (Auto), so starting it again is still the same run.
    pub fn with_auto_mmproj(&self, model_path: Option<&str>) -> Profile {
        let model = model_path.unwrap_or(&self.model);
        if self.mmproj_choice() != Mmproj::Auto || !takes_mmproj(self.engine) || !model.to_ascii_lowercase().ends_with(".gguf") {
            return self.clone();
        }
        match mmproj_beside(model) {
            Some(found) => Profile { mmproj: Some(found), ..self.clone() },
            None => self.clone(),
        }
    }
}

/// The vision projector beside a model: from `siblings` (the file names in the model's folder),
/// the `mmproj*.gguf` that belongs to `model_file`. In a folder that holds only this model (one
/// download, any number of quants or split parts) any projector is used; in a shared folder only
/// one whose name carries the model's name, since a projector from another model stops the
/// server from loading. Among several, one named for the model wins, then F16, BF16, Q8_0, F32.
pub fn matching_mmproj(model_file: &str, siblings: &[String]) -> Option<String> {
    let base = model_base(model_file);
    let is_mmproj = |n: &str| crate::library::scan::is_projector_name(n);
    if base.is_empty() {
        return None;
    }
    let one_model = siblings.iter().filter(|n| n.to_ascii_lowercase().ends_with(".gguf") && !is_mmproj(n)).all(|n| model_base(n) == base);
    let named = |n: &str| {
        let key = mmproj_key(n);
        !key.is_empty() && (base.starts_with(&key) || key.starts_with(&base))
    };
    let precision = |n: &str| {
        let l = n.to_ascii_lowercase();
        if l.contains("bf16") {
            1
        } else if l.contains("f16") {
            0
        } else if l.contains("q8") {
            2
        } else if l.contains("f32") {
            3
        } else {
            4
        }
    };
    siblings
        .iter()
        .filter(|n| is_mmproj(n) && (one_model || named(n)))
        .min_by_key(|n| (!named(n), precision(n), n.len(), n.to_string()))
        .cloned()
}

/// Letters and digits only, lowercase.
fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

/// A GGUF's model name without the extension, split suffix and quant label, squashed:
/// `Qwen3.6-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf` -> `qwen3635ba3b`.
fn model_base(file: &str) -> String {
    let name = file.rsplit(['/', '\\']).next().unwrap_or(file);
    let lower = name.to_ascii_lowercase();
    let mut stem = lower.strip_suffix(".gguf").unwrap_or(&lower).to_string();
    // Split suffix: -00001-of-00002
    if let Some(pos) = stem.rfind("-of-") {
        let (head, tail) = stem.split_at(pos);
        if !tail[4..].is_empty() && tail[4..].chars().all(|c| c.is_ascii_digit()) {
            if let Some(dash) = head.rfind('-') {
                if head[dash + 1..].chars().all(|c| c.is_ascii_digit()) {
                    stem.truncate(dash);
                }
            }
        }
    }
    if let Some(q) = crate::hf::gguf_quant(&format!("{stem}.gguf")) {
        if let Some(pos) = stem.rfind(&q.to_ascii_lowercase()) {
            stem.truncate(pos);
        }
    }
    let mut stem = stem.trim_end_matches(['-', '_', '.']).to_string();
    for tag in ["-ud", "_ud", ".ud"] {
        if let Some(s) = stem.strip_suffix(tag) {
            stem = s.to_string();
            break;
        }
    }
    squash(&stem)
}

/// A projector's model name: the file name without `mmproj`, the extension, the precision and a
/// generic `model` (`mmproj-Qwen3.6-35B-A3B-F16.gguf` -> `qwen3635ba3b`; `mmproj-F16.gguf` and
/// `mmproj-model-f16.gguf` -> empty).
fn mmproj_key(file: &str) -> String {
    let lower = file.to_ascii_lowercase();
    let mut s = squash(lower.strip_suffix(".gguf").unwrap_or(&lower));
    if let Some(rest) = s.strip_prefix("mmproj") {
        s = rest.to_string();
    }
    for suffix in ["bf16", "f16", "f32", "q80", "q8"] {
        if let Some(rest) = s.strip_suffix(suffix) {
            s = rest.to_string();
            break;
        }
    }
    if s == "model" {
        s.clear();
    }
    s
}

/// Suffix of the run name Anvil gives a launch without a saved profile (`lmstudio-quick`).
pub const QUICK_SUFFIX: &str = "-quick";

/// The internal run name of a quick launch of `engine_id` (the engine's serde id, `lmstudio`).
/// It keys logs and Stop; it is never a model name and the UI never shows it as one.
pub fn quick_launch_name(engine_id: &str) -> String {
    format!("{engine_id}{QUICK_SUFFIX}")
}

/// Whether a run or profile name is a quick launch's internal name (`<engine id>-quick`).
pub fn is_quick_launch(name: &str) -> bool {
    name.strip_suffix(QUICK_SUFFIX).is_some_and(|id| serde_json::from_value::<EngineKind>(serde_json::Value::String(id.to_string())).is_ok())
}

/// Windows device names (`CON`, `NUL`, `COM1`, ...), which cannot be file names there, with or
/// without an extension (`nul.toml` is the device too).
pub fn is_windows_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem[3..].chars().all(|c| c.is_ascii_digit() && c != '0'))
}

/// Whether a run key is a quick launch's: `<engine id>-quick`, or `<engine id>-quick-<model>`
/// (one per model, as the llama.cpp router and LM Studio key them). Saved profiles cannot have
/// such a name (`Profile::validate`), so a profile with "-quick-" elsewhere in its name stays a
/// profile.
pub fn is_quick_run_key(key: &str) -> bool {
    is_quick_launch(key) || key.split_once(&format!("{QUICK_SUFFIX}-")).is_some_and(|(id, rest)| !rest.is_empty() && is_quick_launch(&format!("{id}{QUICK_SUFFIX}")))
}

/// The profile a quick launch runs: Auto sizing (each engine's own defaults), thinking left to
/// the engine and the model (no `--reasoning-budget 0`, no template switch), nothing else set.
/// `context` and `parallel` stay Auto unless given.
pub fn quick_profile(engine: EngineKind, model: Option<String>, port: Option<u16>, context: Option<u64>, parallel: Option<u32>) -> Profile {
    let id = serde_json::to_value(engine).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| "engine".into());
    Profile {
        name: quick_launch_name(&id),
        engine,
        model: model.unwrap_or_default(),
        context,
        parallel,
        thinking: Thinking::Default,
        port,
        ..Profile::default()
    }
}

/// Size a llama.cpp quick launch (L's 0.5.1 decision): a model file with no context set starts
/// with 32K (`fit::QUICK_LAUNCH_CONTEXT`) when the model allows more and 32K fits in GPU memory
/// (`fit::quick_launch_context_for`), so it does not fill memory with a context nobody asked
/// for; otherwise context stays Auto and llama.cpp sizes it (`--fit`). Other engines, a model
/// that is not a file and a set context are left alone. `budget` is read only when needed
/// (hardware detection is not free). Saved profiles never go through this: Auto stays Auto.
pub fn cap_quick_launch_context(p: &mut Profile, budget: impl FnOnce() -> crate::library::fit::MemoryBudget) {
    if p.engine != EngineKind::LlamaCpp || p.context.is_some() {
        return;
    }
    let path = std::path::Path::new(&p.model);
    if !path.is_file() {
        return;
    }
    p.context = crate::library::fit::quick_launch_context_for(path, &budget(), p.parallel);
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL: &str = r#"
name = "qwen36-32k-lmstudio"
engine = "lmstudio"
model = "qwen3.6-35b-a3b"
context = 32768
parallel = 4
gpu_layers = "max"
kv_cache = "q8_0"
flash_attention = true
thinking = "off"
port = 1235
temperature = 0.0

[extra]
"--top-k" = 20
"mlock" = true
"no-mmap" = false
"chat-template" = "chatml"
"#;

    fn llama() -> Profile {
        Profile {
            name: "llama-test".into(),
            engine: EngineKind::LlamaCpp,
            model: "C:/models/q.gguf".into(),
            context: Some(16384),
            parallel: Some(2),
            gpu_layers: GpuLayers::Count(40),
            thinking: Thinking::On,
            ..Profile::default()
        }
    }

    #[test]
    fn toml_round_trip_and_defaults() {
        let p = Profile::from_toml(FULL).unwrap();
        assert_eq!(p.engine, EngineKind::LmStudio);
        assert_eq!(p.gpu_layers, GpuLayers::Max);
        assert_eq!((p.context, p.parallel), (Some(32768), Some(4)), "explicit values written by older Anvil stay explicit");
        assert_eq!(p.extra.len(), 4);
        let again = Profile::from_toml(&p.to_toml().unwrap()).unwrap();
        assert_eq!(p, again);
        // A file from before 0.5.1 that names none of them keeps that version's defaults.
        let min = Profile::from_toml("name='a'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        assert_eq!((min.context, min.parallel, min.gpu_layers.clone()), (Some(8192), Some(1), GpuLayers::Max));
        assert_eq!(min.thinking, Thinking::Off);
        // 0 meant "the engine decides" (llama.cpp's -c 0, no Ollama variable): Auto now.
        let zero = Profile::from_toml("name='a'\nengine='ollama'\nmodel='m'\ncontext=0\nparallel=0\n").unwrap();
        assert_eq!((zero.context, zero.parallel), (None, None));
        // An export written as JSON by 0.5.0 loads with its numbers; JSON null is Auto.
        let old_json = serde_json::json!({"name": "a", "engine": "llamacpp", "model": "m.gguf", "context": 16384, "parallel": 2, "gpu_layers": "max", "thinking": "off"});
        let j: Profile = serde_json::from_value(old_json).unwrap();
        assert_eq!((j.context, j.parallel, j.gpu_layers.clone()), (Some(16384), Some(2), GpuLayers::Max));
        let nulls: Profile = serde_json::from_value(serde_json::json!({"name": "a", "engine": "llamacpp", "model": "m", "context": null, "parallel": null, "gpu_layers": "auto"})).unwrap();
        assert_eq!((nulls.context, nulls.parallel, nulls.gpu_layers.clone()), (None, None, GpuLayers::Auto));
        assert_eq!(serde_json::to_value(&nulls).unwrap()["context"], "auto", "Auto is written out, never left to the missing-key default");
        let n = Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ngpu_layers=12\n").unwrap();
        assert_eq!(n.gpu_layers, GpuLayers::Count(12));
        assert!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ngpu_layers='lots'\n").is_err());
        assert!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ncontext=-5\n").is_err());
        assert!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ncontext='big'\n").is_err());
    }

    #[test]
    fn auto_is_written_out_and_read_back() {
        let p = Profile { name: "a".into(), model: "m.gguf".into(), ..Profile::default() };
        let text = p.to_toml().unwrap();
        assert!(text.contains("context = \"auto\"") && text.contains("parallel = \"auto\"") && text.contains("gpu_layers = \"auto\""), "{text}");
        // Only the fields that are set appear: no empty performance keys.
        assert!(!text.contains("batch") && !text.contains("mlock") && !text.contains("cpu_moe"), "{text}");
        assert_eq!(Profile::from_toml(&text).unwrap(), p);
        let hand = Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ncontext='AUTO'\nparallel='4'\n").unwrap();
        assert_eq!((hand.context, hand.parallel), (None, Some(4)));
    }

    #[test]
    fn performance_fields_round_trip() {
        let text = r#"
name = "moe"
engine = "llamacpp"
model = "m.gguf"
cpu_moe = "all"
experts = 8
batch = 4096
ubatch = 1024
threads = 8
threads_batch = 16
mlock = true
no_mmap = true
kv_cache = "q8_0"
kv_cache_v = "f16"
draft_model = "d.gguf"
draft_max = 16
draft_min = 2
fit_target = 2048
tensor_split = "3,1"
main_gpu = 1
mmproj = "off"
top_k = 20
top_p = 0.95
min_p = 0.05
repeat_penalty = 1.1
"#;
        let p = Profile::from_toml(text).unwrap();
        assert_eq!(p.cpu_moe, Some(CpuMoe::All));
        assert_eq!((p.batch, p.ubatch, p.threads, p.threads_batch), (Some(4096), Some(1024), Some(8), Some(16)));
        assert!(p.mlock && p.no_mmap);
        assert_eq!(p.kv_v(), Some("f16"));
        assert_eq!(p.mmproj_choice(), Mmproj::Off);
        assert!(p.validate().is_empty(), "{:?}", p.validate());
        assert_eq!(Profile::from_toml(&p.to_toml().unwrap()).unwrap(), p);
        let layers = Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ncpu_moe=12\n").unwrap();
        assert_eq!(layers.cpu_moe, Some(CpuMoe::Layers(12)));
        assert!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ncpu_moe='some'\n").is_err());
    }

    #[test]
    fn valid_profile_has_no_problems() {
        assert!(Profile::from_toml(FULL).unwrap().validate().is_empty());
        assert!(llama().validate().is_empty());
        assert!(Profile { name: "a".into(), model: "m".into(), ..Profile::default() }.validate().is_empty(), "Auto everywhere is valid");
    }

    #[test]
    fn validation_messages() {
        let mut p = llama();
        p.name = "".into();
        p.model = "  ".into();
        p.context = Some(100);
        p.parallel = Some(0);
        p.kv_cache = Some("q3".into());
        p.port = Some(0);
        p.temperature = Some(3.0);
        assert_eq!(
            p.validate(),
            vec![
                "name is required",
                "model is required",
                "context must be Auto or between 512 and 2097152 tokens",
                "parallel must be Auto or between 1 and 64",
                "unknown kv_cache type 'q3'",
                "port must not be 0",
                "temperature must be between 0 and 2",
            ]
        );
        let mut p = llama();
        p.name = "has space".into();
        p.kv_cache = Some("Q8_0".into());
        assert_eq!(p.validate(), vec!["name may only contain letters, digits, '-', '_' and '.'"]);
    }

    #[test]
    fn performance_ranges_are_plain_sentences() {
        let mut p = llama();
        p.cpu_moe = Some(CpuMoe::Layers(0));
        p.batch = Some(8);
        p.ubatch = Some(100_000);
        p.threads = Some(0);
        p.draft_model = Some(" ".into());
        p.draft_max = Some(4);
        p.draft_min = Some(8);
        p.tensor_split = Some("3,,1".into());
        p.main_gpu = Some(64);
        p.top_p = Some(1.5);
        p.repeat_penalty = Some(-1.0);
        p.kv_cache_v = Some("q2".into());
        assert_eq!(
            p.validate(),
            vec![
                "unknown kv_cache_v type 'q2'",
                "MoE layers on the CPU must be \"all\" or between 1 and 999",
                "batch must be between 16 and 65536 tokens",
                "ubatch must be between 16 and 65536 tokens",
                "threads must be between 1 and 1024",
                "main GPU must be between 0 and 63",
                "draft min must not be larger than draft max",
                "draft model must not be empty; clear the field to turn speculative decoding off",
                "tensor split must be numbers separated by commas, like 3,1",
                "top_p must be between 0 and 1",
                "repeat penalty must be between 0 and 2",
            ]
        );
        assert_eq!(parse_tensor_split("3, 1"), Some(vec![3.0, 1.0]));
        assert_eq!(parse_tensor_split("0.6/0.4"), Some(vec![0.6, 0.4]));
        assert!(parse_tensor_split("a,1").is_none() && parse_tensor_split("").is_none() && parse_tensor_split("-1").is_none());
    }

    #[test]
    fn llama_server_arguments() {
        let p = llama();
        assert_eq!(
            p.llama_server_args("C:/models/q.gguf"),
            vec!["-m", "C:/models/q.gguf", "-c", "32768", "-np", "2", "-ngl", "40", "--host", "127.0.0.1", "--port", "9931", "-lv", "4", "--jinja"]
        );
        let mut p = Profile::from_toml(FULL).unwrap();
        p.engine = EngineKind::LlamaCpp;
        assert_eq!(
            p.llama_server_args("/m.gguf"),
            vec![
                "-m", "/m.gguf", "-c", "131072", "-np", "4", "-ngl", "all", "--host", "127.0.0.1", "--port", "1235", "-lv", "4",
                "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0", "--jinja", "--reasoning", "off", "--temp", "0",
                "--top-k", "20", "--chat-template", "chatml", "--mlock",
            ]
        );
        let mut off = llama();
        off.gpu_layers = GpuLayers::Off;
        off.flash_attention = Some(false);
        let a = off.llama_server_args("x");
        assert_eq!(&a[6..8], &["-ngl", "0"]);
        assert!(a.windows(2).any(|w| w == ["-fa", "off"]));
    }

    #[test]
    fn auto_emits_no_flag_so_llama_cpp_fits_it() {
        let auto = Profile { name: "a".into(), model: "m.gguf".into(), ..Profile::default() };
        let a = auto.llama_server_args("/m.gguf");
        assert_eq!(a, vec!["-m", "/m.gguf", "--host", "127.0.0.1", "--port", "9931", "-lv", "4", "--jinja", "--reasoning", "off"]);
        // Builds without --reasoning (and llamafile) keep --reasoning-budget 0.
        let legacy = auto.llama_server_args_with("/m.gguf", LlamaNames::LEGACY);
        assert!(legacy.windows(2).any(|w| w == ["--reasoning-budget", "0"]), "{legacy:?}");
        // Context set, slots Auto: the context is the shared pool (one request can use it all).
        let mut c = auto.clone();
        c.context = Some(32768);
        let a = c.llama_server_args("/m.gguf");
        assert!(a.windows(2).any(|w| w == ["-c", "32768"]) && !a.contains(&"-np".to_string()), "{a:?}");
        assert_eq!(c.total_context(), Some(32768));
        // Slots set, context Auto: llama.cpp picks the context and splits it over the slots.
        let mut s = auto.clone();
        s.parallel = Some(2);
        let a = s.llama_server_args("/m.gguf");
        assert!(a.windows(2).any(|w| w == ["-np", "2"]) && !a.contains(&"-c".to_string()), "{a:?}");
        assert_eq!(s.total_context(), None);
    }

    #[test]
    fn every_performance_field_reaches_llama_server() {
        let mut p = llama();
        p.thinking = Thinking::Default;
        p.kv_cache = Some("q8_0".into());
        p.kv_cache_v = Some("q4_0".into());
        p.flash_attention = Some(true);
        p.cpu_moe = Some(CpuMoe::Layers(20));
        p.batch = Some(4096);
        p.ubatch = Some(1024);
        p.threads = Some(8);
        p.threads_batch = Some(16);
        p.mlock = true;
        p.fit_target = Some(2048);
        p.tensor_split = Some("3,1".into());
        p.main_gpu = Some(1);
        p.mmproj = Some("C:/m/mmproj-F16.gguf".into());
        p.draft_model = Some("C:/m/draft.gguf".into());
        p.draft_max = Some(16);
        p.draft_min = Some(2);
        p.top_k = Some(20);
        p.top_p = Some(0.95);
        p.min_p = Some(0.05);
        p.repeat_penalty = Some(1.1);
        let a = p.llama_server_args("q.gguf");
        let tail: Vec<&str> = a[12..].iter().map(String::as_str).collect();
        assert_eq!(
            tail,
            vec![
                "-lv", "4", "-fa", "on", "-ctk", "q8_0", "-ctv", "q4_0", "--n-cpu-moe", "20", "--batch-size", "4096", "--ubatch-size", "1024",
                "--threads", "8", "--threads-batch", "16", "--load-mode", "mmap+mlock", "--fit-target", "2048", "--tensor-split", "3,1",
                "--main-gpu", "1", "--mmproj", "C:/m/mmproj-F16.gguf", "--spec-draft-model", "C:/m/draft.gguf", "--spec-draft-n-max", "16",
                "--spec-draft-n-min", "2", "--jinja", "--top-k", "20", "--top-p", "0.95", "--min-p", "0.05", "--repeat-penalty", "1.1",
            ]
        );
        // Builds before the renames take the old spellings.
        let old = p.llama_server_args_with("q.gguf", LlamaNames::LEGACY);
        for w in [["--mlock", "--fit-target"], ["--model-draft", "C:/m/draft.gguf"], ["--draft-max", "16"], ["--draft-min", "2"]] {
            assert!(old.windows(2).any(|x| x == w), "{w:?} in {old:?}");
        }
        assert!(!old.iter().any(|x| x == "--load-mode" || x.starts_with("--spec-")));
        assert!(!old.contains(&"-lv".to_string()), "older builds print the load details at their default level");
        // The load modes keep the old flags' meaning.
        let mode = |mlock: bool, no_mmap: bool| {
            let mut q = llama();
            q.mlock = mlock;
            q.no_mmap = no_mmap;
            let a = q.llama_server_args("q.gguf");
            a.iter().position(|x| x == "--load-mode").map(|i| a[i + 1].clone())
        };
        assert_eq!(mode(true, false).as_deref(), Some("mmap+mlock"));
        assert_eq!(mode(true, true).as_deref(), Some("mlock"));
        assert_eq!(mode(false, true).as_deref(), Some("none"));
        assert_eq!(mode(false, false), None);
        // `cpu_moe = "all"`, an "off" projector, no draft model: nothing for the draft limits.
        let mut q = llama();
        q.cpu_moe = Some(CpuMoe::All);
        q.mmproj = Some("off".into());
        q.draft_max = Some(8);
        let a = q.llama_server_args("q.gguf");
        assert!(a.contains(&"--cpu-moe".to_string()) && !a.iter().any(|x| x == "--mmproj" || x.contains("draft")), "{a:?}");
    }

    #[test]
    fn lms_arguments() {
        let p = Profile::from_toml(FULL).unwrap();
        assert_eq!(
            p.lms_load_args(),
            vec!["load", "qwen3.6-35b-a3b", "--context-length", "131072", "--parallel", "4", "--gpu", "max", "--identifier", "qwen36-32k-lmstudio", "-y"]
        );
        let mut c = llama();
        assert_eq!(c.lms_load_args(), vec!["load", "C:/models/q.gguf", "--context-length", "32768", "--parallel", "2", "--identifier", "llama-test", "-y"]);
        c.gpu_layers = GpuLayers::Off;
        assert!(c.lms_load_args().windows(2).any(|w| w == ["--gpu", "off"]));
        // Auto: LM Studio chooses context, slots and offload itself.
        let auto = Profile { name: "a".into(), engine: EngineKind::LmStudio, model: "qwen3".into(), ..Profile::default() };
        assert_eq!(auto.lms_load_args(), vec!["load", "qwen3", "--identifier", "a", "-y"]);
    }

    #[test]
    fn quick_launch_names_never_become_a_model_identifier() {
        assert_eq!(quick_launch_name("lmstudio"), "lmstudio-quick");
        assert!(is_quick_launch("lmstudio-quick") && is_quick_launch("llamacpp-quick"));
        assert!(!is_quick_launch("my-quick") && !is_quick_launch("lmstudio") && !is_quick_launch("qwen36-lmstudio"));
        assert!(is_quick_run_key("llamacpp-quick-Qwen3-8B") && is_quick_run_key("llamacpp-quick"));
        assert!(!is_quick_run_key("my-quick-test") && !is_quick_run_key("llamacpp-quick-"), "only an engine's own quick prefix");
        let p = Profile { name: "llamacpp-quick-x".into(), model: "m.gguf".into(), ..Profile::default() };
        assert!(p.validate().iter().any(|e| e.contains("quick")));
        let p = Profile { name: "my-quick-test".into(), model: "m.gguf".into(), ..Profile::default() };
        assert!(p.validate().is_empty());
        for bad in ["CON", "nul", "Com1", "lpt9.x", "trailing."] {
            let p = Profile { name: bad.into(), model: "m.gguf".into(), ..Profile::default() };
            assert!(!p.validate().is_empty(), "{bad}");
        }
        for ok in ["console", "COM10", "com0", "null"] {
            let p = Profile { name: ok.into(), model: "m.gguf".into(), ..Profile::default() };
            assert!(p.validate().is_empty(), "{ok}");
        }
        let mut q = Profile::from_toml(FULL).unwrap();
        q.name = quick_launch_name("lmstudio");
        let a = q.lms_load_args();
        assert!(!a.iter().any(|x| x == "--identifier" || x == "lmstudio-quick"), "{a:?}");
        assert_eq!(a.last().unwrap(), "-y");
    }

    #[test]
    fn quick_launches_leave_sizing_and_thinking_to_the_engine() {
        let q = quick_profile(EngineKind::LlamaCpp, Some("m.gguf".into()), None, None, None);
        assert_eq!(q.name, "llamacpp-quick");
        assert_eq!((q.context, q.parallel, q.gpu_layers.clone(), q.thinking.clone()), (None, None, GpuLayers::Auto, Thinking::Default));
        let a = q.llama_server_args("/m.gguf");
        assert!(!a.iter().any(|x| x == "--reasoning-budget" || x == "-c" || x == "-np" || x == "-ngl"), "{a:?}");
        assert_eq!(q.request_overrides(), serde_json::json!({}));
        let sized = quick_profile(EngineKind::LmStudio, None, Some(1240), Some(8192), Some(2));
        assert_eq!((sized.context, sized.parallel, sized.port), (Some(8192), Some(2), Some(1240)));
    }

    #[test]
    fn only_a_llama_cpp_model_file_with_auto_context_gets_the_quick_launch_cap() {
        use crate::library::fit::MemoryBudget;
        let never = || -> MemoryBudget { panic!("the budget is read only for a llama.cpp model file") };
        let mut not_a_file = quick_profile(EngineKind::LlamaCpp, Some("unsloth/Qwen3.6-GGUF@Q4_K_M".into()), None, None, None);
        cap_quick_launch_context(&mut not_a_file, never);
        assert_eq!(not_a_file.context, None);
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("m.gguf");
        std::fs::write(&file, b"GGUF").unwrap();
        let model = file.to_string_lossy().to_string();
        let mut lms = quick_profile(EngineKind::LmStudio, Some(model.clone()), None, None, None);
        cap_quick_launch_context(&mut lms, never);
        assert_eq!(lms.context, None);
        let mut set = quick_profile(EngineKind::LlamaCpp, Some(model.clone()), None, Some(8192), None);
        cap_quick_launch_context(&mut set, never);
        assert_eq!(set.context, Some(8192));
        // A file whose header cannot be read: the budget is read, the context stays Auto.
        let mut unreadable = quick_profile(EngineKind::LlamaCpp, Some(model), None, None, None);
        let mut read = false;
        cap_quick_launch_context(&mut unreadable, || {
            read = true;
            MemoryBudget { vram_bytes: 1 << 40, ram_bytes: 1 << 40, unified: false, gpu_share: 1.0 }
        });
        assert!(read);
        assert_eq!(unreadable.context, None);
        // With the cap the line has -c 32768 and nothing else sized.
        let mut capped = quick_profile(EngineKind::LlamaCpp, Some("m.gguf".into()), None, None, None);
        capped.context = Some(crate::library::fit::QUICK_LAUNCH_CONTEXT);
        let a = capped.llama_server_args("/m.gguf");
        assert!(a.windows(2).any(|w| w == ["-c", "32768"]), "{a:?}");
        assert!(!a.iter().any(|x| x == "-np" || x == "-ngl"), "{a:?}");
    }

    #[test]
    fn request_overrides_follow_thinking() {
        let p = Profile::from_toml(FULL).unwrap();
        assert_eq!(
            p.request_overrides(),
            serde_json::json!({"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false},"temperature":0.0})
        );
        let on = llama();
        assert_eq!(on.request_overrides(), serde_json::json!({"chat_template_kwargs":{"enable_thinking":true}}));
        let mut d = llama();
        d.thinking = Thinking::Default;
        d.temperature = Some(0.7);
        assert_eq!(d.request_overrides(), serde_json::json!({"temperature":0.7}));
    }

    #[test]
    fn samplers_go_into_every_request() {
        let mut p = llama();
        p.thinking = Thinking::Default;
        p.top_k = Some(20);
        p.top_p = Some(0.8);
        p.min_p = Some(0.0);
        p.repeat_penalty = Some(1.05);
        assert_eq!(p.request_overrides(), serde_json::json!({"top_k":20,"top_p":0.8,"min_p":0.0,"repeat_penalty":1.05}));
        p.engine = EngineKind::MlxLm;
        assert_eq!(p.request_overrides()["repetition_penalty"], 1.05, "MLX-LM reads repetition_penalty");
    }

    #[test]
    fn raw_args_and_env_round_trip_and_go_last() {
        let mut p = llama();
        p.args = vec!["--mlock".into(), "--override-kv".into(), "a=b c".into()];
        p.env.insert("CUDA_VISIBLE_DEVICES".into(), "0".into());
        assert_eq!(Profile::from_toml(&p.to_toml().unwrap()).unwrap(), p);
        let a = p.llama_server_args("x");
        assert_eq!(&a[a.len() - 3..], &["--mlock", "--override-kv", "a=b c"]);
        assert_eq!(p.lms_load_args().last().unwrap(), "a=b c");
        // Files written before these fields existed still load, and stay free of them.
        let old = Profile::from_toml("name='a'\nengine='ollama'\nmodel='m'\n").unwrap();
        assert!(old.args.is_empty() && old.env.is_empty());
        let text = old.to_toml().unwrap();
        assert!(!text.contains("[env]") && !text.contains("args"));
    }

    #[test]
    fn warns_when_drafting_with_experts_in_ram() {
        let warned = |p: &Profile| p.command_preview("llama-server", None).warnings.iter().any(|w| w.contains("drafting can backfire"));
        let base = Profile { name: "p".into(), engine: EngineKind::LlamaCpp, model: "/m.gguf".into(), ..Profile::default() };
        let split = Profile { cpu_moe: Some(CpuMoe::Layers(20)), ..base.clone() };
        assert!(!warned(&split), "no drafting");
        assert!(!warned(&Profile { draft_model: Some("/d.gguf".into()), ..base.clone() }), "no experts in RAM");
        assert!(warned(&Profile { draft_model: Some("/d.gguf".into()), ..split.clone() }));
        assert!(warned(&Profile { spec_type: Some("draft-mtp".into()), ..split.clone() }));
        assert!(!warned(&Profile { spec_type: Some("ngram-mod".into()), ..split.clone() }), "n-gram drafting runs no model");
        // Raw arguments count too.
        assert!(warned(&Profile { args: vec!["-md".into(), "/d.gguf".into(), "-ncmoe".into(), "20".into()], ..base }));
    }

    #[test]
    fn spec_type_moe_cache_cache_ram_and_f8_kv() {
        let p = Profile { name: "p".into(), model: "/m.gguf".into(), spec_type: Some("ngram-mod".into()), moe_cache_mib: Some(2048), cache_ram_mib: Some(1024), kv_cache: Some("f8_e4m3".into()), thinking: Thinking::Default, ..Profile::default() };
        assert!(p.validate().is_empty(), "{:?}", p.validate());
        let a = p.llama_server_args_with("/m.gguf", LlamaNames::CURRENT);
        for pair in [["--spec-type", "ngram-mod"], ["--moe-cache-mib", "2048"], ["--cache-ram", "1024"], ["-ctk", "f8_e4m3"]] {
            assert!(a.windows(2).any(|w| w[0] == pair[0] && w[1] == pair[1]), "{pair:?} in {a:?}");
        }
        // A build whose -ctk help does not list the type, and that has no --spec-type.
        let help = HelpFlags { flags: ["-m", "-ctk", "-ctv", "--jinja", "--cache-ram", "--moe-cache-mib"].iter().map(|s| s.to_string()).collect(), cache_types: vec!["f16".into(), "q8_0".into()], ..Default::default() };
        let w = p.command_preview_with("llama-server", Some("/m.gguf"), Some(&help)).warnings;
        assert!(w.iter().any(|x| x.contains("f8_e4m3") && x.contains("does not") || x.contains("f8_e4m3 is not")), "{w:?}");
        assert!(w.iter().any(|x| x.starts_with("--spec-type")), "{w:?}");
        assert_eq!(crate::library::fit::kv_bytes_per_element("f8_e4m3"), Some(1.0));
    }

    #[test]
    fn an_empty_extra_value_is_a_bare_switch() {
        let mut p = llama();
        p.extra.insert("--no-warmup".into(), toml::Value::String(String::new()));
        p.extra.insert("--alias".into(), toml::Value::String("qwen".into()));
        assert_eq!(p.extra_args(), vec!["--alias", "qwen", "--no-warmup"]);
    }

    #[test]
    fn env_names_are_validated() {
        assert!(valid_env_name("OLLAMA_NUM_PARALLEL"));
        assert!(valid_env_name("_x1"));
        assert!(!valid_env_name("1X"));
        assert!(!valid_env_name("A-B"));
        assert!(!valid_env_name(""));
        let mut p = llama();
        p.env.insert("BAD NAME".into(), "1".into());
        let problems = p.validate();
        assert_eq!(problems.len(), 1);
        assert!(problems[0].contains("BAD NAME"));
        p.env.clear();
        p.args = vec!["a\0b".into()];
        assert_eq!(p.validate(), vec!["arguments and environment values must not contain a NUL character"]);
    }

    #[test]
    fn imported_profiles_cannot_load_code_or_open_the_server_to_the_network() {
        let mut p = llama();
        for k in ["LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "Path", "PYTHONPATH", "NODE_OPTIONS", "LD_LIBRARY_PATH"] {
            p.env.clear();
            p.env.insert(k.into(), "/x".into());
            let problems = p.validate();
            assert!(problems.iter().any(|e| e.contains(k) && e.contains("loads")), "{k}: {problems:?}");
        }
        // The user can allow them on a profile of their own; an import never carries that.
        p.env.clear();
        p.env.insert("LD_LIBRARY_PATH".into(), "/opt/cuda/lib64".into());
        p.env.insert("PATH".into(), "/opt/llama/bin".into());
        p.allow_loader_env = true;
        assert!(p.validate().is_empty(), "{:?}", p.validate());
        assert!(p.imported().validate().iter().any(|e| e.contains("LD_LIBRARY_PATH")));
        let round = Profile::from_toml(&p.to_toml().unwrap()).unwrap();
        assert!(round.allow_loader_env);
        p.allow_loader_env = false;
        p.env.clear();
        p.env.insert("CUDA_VISIBLE_DEVICES".into(), "0".into());
        assert!(p.validate().is_empty());
        for args in [vec!["--host", "0.0.0.0"], vec!["--host=192.168.1.5"]] {
            p.args = args.iter().map(|s| s.to_string()).collect();
            assert!(p.validate().iter().any(|e| e.contains("network")), "{args:?}");
        }
        for args in [vec!["--host", "127.0.0.1"], vec!["--host", "localhost"], vec!["--host", "0.0.0.0", "--api-key", "k"], vec![]] {
            p.args = args.iter().map(|s| s.to_string()).collect();
            assert!(p.validate().is_empty(), "{args:?}");
        }
    }

    #[test]
    fn split_args_handles_quotes_and_windows_paths() {
        assert_eq!(split_args("  --mlock   -t 8 ").unwrap(), vec!["--mlock", "-t", "8"]);
        assert_eq!(split_args(r#"--alias "my model" --x 'a "b"'"#).unwrap(), vec!["--alias", "my model", "--x", "a \"b\""]);
        assert_eq!(split_args(r"--lora C:\models\a.gguf").unwrap(), vec!["--lora", r"C:\models\a.gguf"]);
        assert_eq!(split_args(r#"--x "a\"b" a\ b"#).unwrap(), vec!["--x", "a\"b", "a b"]);
        assert_eq!(split_args("--x ''").unwrap(), vec!["--x", ""]);
        assert!(split_args("").unwrap().is_empty());
        assert_eq!(split_args("--x \"open").unwrap_err(), "unclosed double quote");
        assert_eq!(split_args("--x 'open").unwrap_err(), "unclosed single quote");
    }

    #[test]
    fn quoted_args_split_back_to_themselves() {
        for a in ["plain", "--x=1", "two words", "quote\"in", r"C:\a b\c.gguf", r"C:\m\a.gguf", r"\\nas\my models\", "a\\\"b", r"x\\\y z", ""] {
            assert_eq!(split_args(&quote_arg(a)).unwrap(), vec![a.to_string()], "{a}");
        }
        assert_eq!(quote_arg("C:/m/a.gguf"), "C:/m/a.gguf");
        assert_eq!(quote_arg(r"C:\a b\c.gguf"), r#""C:\a b\c.gguf""#);
    }

    #[test]
    fn command_preview_shows_the_exact_line_and_warns() {
        let mut p = llama();
        p.args = vec!["--port".into(), "9000".into(), "--alias".into(), "my model".into()];
        p.env.insert("CUDA_VISIBLE_DEVICES".into(), "1".into());
        let c = p.command_preview("C:/Program Files/llama/llama-server.exe", Some("C:/m/q.gguf"));
        assert_eq!(c.args[1], "C:/m/q.gguf");
        assert!(c.line.starts_with("\"C:/Program Files/llama/llama-server.exe\" -m C:/m/q.gguf -c 32768"), "{}", c.line);
        assert!(c.line.ends_with("--port 9000 --alias \"my model\""), "{}", c.line);
        assert_eq!(c.env, vec![("CUDA_VISIBLE_DEVICES".to_string(), "1".to_string())]);
        assert_eq!(c.warnings.len(), 1);
        assert!(c.warnings[0].starts_with("--port is already set from the port field"));
        assert!(c.errors.is_empty());
        assert_eq!(c.checked_against, None);

        let mut o = llama();
        o.engine = EngineKind::Ollama;
        o.args = vec!["--x".into()];
        let c = o.command_preview(default_program(EngineKind::Ollama), None);
        assert_eq!(c.line, "ollama serve");
        assert!(c.warnings.iter().any(|w| w.contains("does not take raw arguments")));
    }

    #[test]
    fn repeats_are_caught_in_any_spelling_but_only_when_anvil_sets_the_flag() {
        let mut p = llama();
        p.batch = Some(1024);
        p.extra.insert("ctx-size".into(), toml::Value::Integer(4096));
        p.args = vec!["-b".into(), "512".into(), "--threads".into(), "8".into()];
        let c = p.command_preview("llama-server", None);
        assert!(c.warnings.iter().any(|w| w.starts_with("--ctx-size is already set from the context field")), "{:?}", c.warnings);
        assert!(c.warnings.iter().any(|w| w.starts_with("-b is already set from the batch field")), "{:?}", c.warnings);
        assert!(!c.warnings.iter().any(|w| w.starts_with("--threads")), "threads is not set, so a raw --threads is fine");
        let mut auto = Profile { name: "a".into(), model: "m.gguf".into(), ..Profile::default() };
        auto.args = vec!["-c".into(), "65536".into()];
        assert!(auto.command_preview("llama-server", None).warnings.is_empty(), "context is Auto, so -c is the only one");
    }

    #[test]
    fn the_built_in_flag_count_is_what_a_full_profile_sets() {
        // Every field set: each llama-server setting Anvil counts as built in reaches the line,
        // and nothing reaches it from a field without being counted.
        let mut p = llama();
        p.gpu_layers = GpuLayers::Max;
        p.flash_attention = Some(true);
        p.kv_cache = Some("q8_0".into());
        p.cpu_moe = Some(CpuMoe::All);
        (p.batch, p.ubatch, p.threads, p.threads_batch) = (Some(2048), Some(512), Some(8), Some(8));
        p.mlock = true;
        p.fit_target = Some(1024);
        p.tensor_split = Some("1,1".into());
        p.main_gpu = Some(0);
        p.mmproj = Some("/m/mmproj-F16.gguf".into());
        p.draft_model = Some("/m/draft.gguf".into());
        (p.draft_max, p.draft_min) = (Some(8), Some(1));
        p.spec_type = Some("ngram-mod".into());
        (p.moe_cache_mib, p.cache_ram_mib) = (Some(1024), Some(2048));
        p.thinking = Thinking::Off;
        p.temperature = Some(0.7);
        (p.top_k, p.top_p, p.min_p, p.repeat_penalty) = (Some(40), Some(0.9), Some(0.05), Some(1.1));
        let flags = flags_in(&p.llama_server_args("/m/q.gguf"));
        let groups = managed_flags(EngineKind::LlamaCpp);
        for f in flags.iter().filter(|f| *f != "--jinja") {
            assert!(groups.iter().any(|(spellings, _)| spellings.contains(&f.as_str())), "{f} is set from a field but not counted");
        }
        for (spellings, field) in groups {
            assert!(flags.iter().any(|f| spellings.contains(&f.as_str())), "{field} is counted but never set");
        }
        assert_eq!(llama_server_builtin_flags(), groups.len());
        let line = crate::engines::catalog::llama_flags_line();
        assert_eq!(line, format!("Any llama-server flag can be passed as a raw argument; {} are built in.", groups.len()));
    }

    #[test]
    fn flags_are_checked_against_the_installed_build() {
        let help = HelpFlags::parse(include_str!("../tests/fixtures/engines/llama-server-help.txt"));
        let mut p = llama();
        p.args = vec!["--draft-max".into(), "8".into(), "--made-up".into(), "--top-k=40".into(), "-1".into()];
        p.extra.insert("--no-mmproj".into(), toml::Value::Boolean(true));
        let c = p.command_preview_with("llama-server", None, Some(&help));
        assert_eq!(c.checked_against.as_deref(), Some("this llama-server build's --help"));
        assert!(
            c.warnings.iter().any(|w| w == "--draft-max was removed from this llama-server build (use --spec-draft-n-max or --spec-ngram-mod-n-max); it would refuse to start"),
            "{:?}",
            c.warnings
        );
        assert!(c.warnings.iter().any(|w| w == "--made-up is not a flag this llama-server build knows; it would refuse to start"));
        // A renamed flag the build no longer lists at all gets the spelling that replaced it.
        let mut m = llama();
        m.args = vec!["--mlock".into()];
        let c = m.command_preview_with("llama-server", None, Some(&help));
        assert!(
            c.warnings.iter().any(|w| w == "--mlock is not a flag this llama-server build knows; it would refuse to start. It was renamed: use --load-mode mmap+mlock"),
            "{:?}",
            c.warnings
        );
        assert!(!c.warnings.iter().any(|w| w.contains("--top-k") || w.contains("--no-mmproj") || w.contains("-1")), "{:?}", c.warnings);
        // Without a build to ask, the known renames are still caught.
        let c = p.command_preview("llama-server", None);
        assert!(c.warnings.iter().any(|w| w.starts_with("--draft-max is an old spelling") && w.ends_with("take --spec-draft-n-max")), "{:?}", c.warnings);
        assert!(!c.warnings.iter().any(|w| w.contains("--made-up")), "unknown flags need the build's help");
        // An old build: its own spellings, and the old raw flag is fine.
        let old = HelpFlags::parse("--draft, --draft-n, --draft-max N       number of tokens to draft\n--mlock                                 keep model in RAM\n");
        let mut q = llama();
        q.draft_model = Some("d.gguf".into());
        q.args = vec!["--draft-max".into(), "8".into()];
        let c = q.command_preview_with("llama-server", None, Some(&old));
        assert!(c.args.contains(&"--model-draft".to_string()));
        assert!(!c.warnings.iter().any(|w| w.contains("--draft-max")), "{:?}", c.warnings);
    }

    #[test]
    fn quantized_v_cache_needs_flash_attention() {
        let mut p = llama();
        p.kv_cache = Some("q8_0".into());
        p.flash_attention = Some(false);
        let c = p.command_preview("llama-server", None);
        assert!(c.warnings.iter().any(|w| w.starts_with("a quantized V cache (q8_0) needs flash attention")), "{:?}", c.warnings);
        p.kv_cache_v = Some("f16".into());
        assert!(p.command_preview("llama-server", None).warnings.is_empty(), "an f16 V cache is fine without flash attention");
        p.kv_cache_v = None;
        p.flash_attention = None;
        assert!(p.command_preview("llama-server", None).warnings.is_empty(), "Auto flash attention is left to llama.cpp");
    }

    #[test]
    fn raw_args_reach_single_executable_engines_too() {
        let mut k = llama();
        k.engine = EngineKind::KoboldCpp;
        k.extra.insert("--usecublas".into(), toml::Value::Boolean(true));
        k.args = vec!["--threads".into(), "8".into()];
        let c = k.command_preview(default_program(EngineKind::KoboldCpp), Some("C:/m/q.gguf"));
        assert!(c.line.starts_with("koboldcpp --model C:/m/q.gguf"), "{}", c.line);
        assert!(c.line.ends_with("--usecublas --threads 8"), "{}", c.line);
        assert!(c.warnings.is_empty(), "{:?}", c.warnings);
    }

    #[test]
    fn preview_lists_what_the_engine_does_not_take() {
        let mut p = llama();
        p.engine = EngineKind::LmStudio;
        p.threads = Some(8);
        let c = p.command_preview("lms", None);
        assert!(c.not_applied.iter().any(|n| n.starts_with("threads 8")), "{:?}", c.not_applied);
        let mut m = llama();
        m.engine = EngineKind::MlxLm;
        m.gpu_layers = GpuLayers::Auto;
        let c = m.command_preview("mlx_lm.server", Some("mlx-community/Qwen3-4B-4bit"));
        assert!(c.not_applied.iter().any(|n| n.starts_with("context")), "{:?}", c.not_applied);
    }

    #[test]
    fn lm_studio_preview_shows_the_load_a_start_sends() {
        // Auto slots and GPU: a REST load, with the lms load line for LM Studio before 0.4.
        let p = Profile { name: "qwen-lms".into(), engine: EngineKind::LmStudio, model: "qwen/qwen3.6-35b-a3b".into(), context: Some(32768), ..Profile::default() };
        let c = p.command_preview("lms", None);
        assert_eq!(c.line, r#"POST /api/v1/models/load {"context_length":32768,"echo_load_config":true,"model":"qwen/qwen3.6-35b-a3b"}"#);
        assert_eq!(c.program, "POST");
        assert_eq!(
            c.load_note.as_deref(),
            Some("When LM Studio is older than 0.4 (no REST load), Anvil runs this instead: lms load qwen/qwen3.6-35b-a3b --context-length 32768 --identifier qwen-lms -y")
        );
        // Slots set: lms load, which takes them, and the preview says why.
        let s = Profile { parallel: Some(4), ..p.clone() };
        let c = s.command_preview("lms", None);
        assert!(c.line.starts_with("lms load qwen/qwen3.6-35b-a3b --context-length 131072 --parallel 4"), "{}", c.line);
        assert_eq!(c.load_note.as_deref(), Some("lms load, not the REST API: only lms load takes 4 parallel slots."));
    }

    #[test]
    fn a_vision_model_starts_with_its_projector() {
        let dir = tempfile::tempdir().unwrap();
        for f in ["Qwen3.6-35B-A3B-Q4_K_M.gguf", "mmproj-F16.gguf", "mmproj-F32.gguf"] {
            std::fs::write(dir.path().join(f), b"x").unwrap();
        }
        let model = dir.path().join("Qwen3.6-35B-A3B-Q4_K_M.gguf").display().to_string();
        let found = dir.path().join("mmproj-F16.gguf").display().to_string();
        assert_eq!(mmproj_beside(&model).as_deref(), Some(found.as_str()));
        assert_eq!(mmproj_beside("Qwen3.6-35B-A3B-Q4_K_M.gguf"), None, "a bare file name is never looked up in the working directory");
        let p = Profile { name: "v".into(), model: model.clone(), ..Profile::default() };
        let started = p.with_auto_mmproj(None);
        assert_eq!(started.mmproj.as_deref(), Some(found.as_str()));
        assert!(started.llama_server_args(&model).windows(2).any(|w| w[0] == "--mmproj" && w[1] == found), "Auto passes the projector");
        let c = started.command_preview("llama-server", None);
        assert_eq!(c.vision.as_deref(), Some("mmproj-F16.gguf"), "the preview says vision is on");
        // "off", an explicit file, an engine without --mmproj and a model with no projector: unchanged.
        let off = Profile { mmproj: Some("off".into()), ..p.clone() };
        assert_eq!(off.with_auto_mmproj(None), off);
        assert_eq!(off.command_preview("llama-server", None).vision, None);
        let ollama = Profile { engine: EngineKind::Ollama, ..p.clone() };
        assert_eq!(ollama.with_auto_mmproj(None), ollama);
        let lonely = tempfile::tempdir().unwrap();
        std::fs::write(lonely.path().join("a-Q4_K_M.gguf"), b"x").unwrap();
        let alone = Profile { model: lonely.path().join("a-Q4_K_M.gguf").display().to_string(), ..p.clone() };
        assert_eq!(alone.with_auto_mmproj(None).mmproj, None);
        assert_eq!(mmproj_beside("/no/such/folder/m.gguf"), None);
    }

    #[test]
    fn mmproj_beside_the_model() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // A repo folder: one model in several quants, generic projectors. F16 wins.
        let repo = names(&["Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", "Qwen3.6-35B-A3B-Q8_0.gguf", "mmproj-BF16.gguf", "mmproj-F16.gguf", "mmproj-F32.gguf"]);
        assert_eq!(matching_mmproj("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", &repo).as_deref(), Some("mmproj-F16.gguf"));
        // A shared folder with other models: only a projector named for this model.
        let shared = names(&["gemma-3-12b-it-Q4_K_M.gguf", "Qwen3.6-35B-A3B-Q4_K_M.gguf", "mmproj-F16.gguf"]);
        assert_eq!(matching_mmproj("Qwen3.6-35B-A3B-Q4_K_M.gguf", &shared), None, "a generic projector could belong to the other model");
        let named = names(&["gemma-3-12b-it-Q4_K_M.gguf", "Qwen3.6-35B-A3B-Q4_K_M.gguf", "mmproj-gemma-3-12b-it-f16.gguf", "mmproj-Qwen3.6-35B-A3B-F16.gguf"]);
        assert_eq!(matching_mmproj("Qwen3.6-35B-A3B-Q4_K_M.gguf", &named).as_deref(), Some("mmproj-Qwen3.6-35B-A3B-F16.gguf"));
        assert_eq!(matching_mmproj("gemma-3-12b-it-Q4_K_M.gguf", &named).as_deref(), Some("mmproj-gemma-3-12b-it-f16.gguf"));
        // Split models count as one model; no projector at all gives none.
        let split = names(&["GLM-4.6V-Q4_K_M-00001-of-00002.gguf", "GLM-4.6V-Q4_K_M-00002-of-00002.gguf", "mmproj-GLM-4.6V-F16.gguf"]);
        assert_eq!(matching_mmproj("GLM-4.6V-Q4_K_M-00001-of-00002.gguf", &split).as_deref(), Some("mmproj-GLM-4.6V-F16.gguf"));
        assert_eq!(matching_mmproj("a-Q4_K_M.gguf", &names(&["a-Q4_K_M.gguf"])), None);
    }
}
