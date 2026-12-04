//! Engine profiles: one named, human-editable TOML file per engine configuration.
//!
//! ```toml
//! name = "qwen36-32k-lmstudio"
//! engine = "lmstudio"
//! model = "qwen3.6-35b-a3b"
//! context = 32768          # per slot
//! parallel = 4
//! gpu_layers = "max"       # "max", "off", or a layer count
//! kv_cache = "q8_0"
//! flash_attention = true
//! thinking = "off"         # "off" (default), "on", or "default" (engine decides)
//! port = 1235
//! temperature = 0.0
//! args = ["--mlock"]       # raw arguments, added last and verbatim (llama.cpp, lms load)
//! [extra]                  # passed through to the engine verbatim
//! "--top-k" = 20
//! [env]                    # environment variables for the engine process
//! OLLAMA_NUM_PARALLEL = "4"
//! ```
//! `engine_build = "b11541"` (top level) pins a profile to one installed engine version.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::Result;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    /// Sent as `reasoning_effort: "none"` and `enable_thinking: false`. The default: it made a real
    /// job 4.2 times faster at similar accuracy on the reference PC.
    #[default]
    Off,
    On,
    /// Leave it to the engine and the model.
    Default,
}

/// GPU offload: `"max"`, `"off"`, or a number of layers. Serialized exactly that way in TOML.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum GpuLayers {
    #[default]
    Max,
    Off,
    Count(u32),
}

impl Serialize for GpuLayers {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        match self {
            GpuLayers::Max => s.serialize_str("max"),
            GpuLayers::Off => s.serialize_str("off"),
            GpuLayers::Count(n) => s.serialize_u32(*n),
        }
    }
}

impl<'de> Deserialize<'de> for GpuLayers {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            S(String),
            N(i64),
        }
        match Raw::deserialize(d)? {
            Raw::S(s) if s.eq_ignore_ascii_case("max") || s.eq_ignore_ascii_case("all") => Ok(GpuLayers::Max),
            Raw::S(s) if s.eq_ignore_ascii_case("off") => Ok(GpuLayers::Off),
            Raw::N(n) if n >= 0 => Ok(GpuLayers::Count(n as u32)),
            other => Err(serde::de::Error::custom(format!(
                "gpu_layers must be \"max\", \"off\" or a layer count, got {:?}",
                match other {
                    Raw::S(s) => s,
                    Raw::N(n) => n.to_string(),
                }
            ))),
        }
    }
}

fn default_context() -> u64 {
    8192
}
fn default_parallel() -> u32 {
    1
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Profile {
    pub name: String,
    pub engine: EngineKind,
    /// The engine's model id (LM Studio key, Ollama tag) or a GGUF path for llama.cpp.
    pub model: String,
    /// Context per slot, in tokens.
    #[serde(default = "default_context")]
    pub context: u64,
    #[serde(default = "default_parallel")]
    pub parallel: u32,
    #[serde(default)]
    pub gpu_layers: GpuLayers,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_cache: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<bool>,
    #[serde(default)]
    pub thinking: Thinking,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, toml::Value>,
    /// Raw arguments appended last, exactly as written (llama.cpp and `lms load`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    /// Environment variables set for the engine process Anvil starts.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    /// Pin this profile to one installed engine version (a build id or tag from
    /// `engines::builds`, such as `b11541`), for llama.cpp, KoboldCpp, llamafile and llama-swap.
    /// Unset: the engine's active version. Lets a model stay on the version that runs it after an
    /// update drops support for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_build: Option<String>,
}

pub const KV_CACHE_TYPES: &[&str] = &["f32", "f16", "bf16", "q8_0", "q5_1", "q5_0", "q4_1", "q4_0", "iq4_nl"];

impl Profile {
    pub fn from_toml(text: &str) -> Result<Profile> {
        Ok(toml::from_str(text)?)
    }

    pub fn to_toml(&self) -> Result<String> {
        Ok(toml::to_string_pretty(self)?)
    }

    /// Problems that would stop the profile from working, as user-facing sentences. Empty = valid.
    /// Checks, in this order:
    /// - name: non-empty, only ASCII letters, digits, `-`, `_`, `.` -> "name may only contain letters, digits, '-', '_' and '.'"
    ///   (an empty name gives "name is required" instead)
    /// - model: non-empty after trimming -> "model is required"
    /// - context: 512..=2_097_152 -> "context must be between 512 and 2097152 tokens"
    /// - parallel: 1..=64 -> "parallel must be between 1 and 64"
    /// - kv_cache, when set: one of `KV_CACHE_TYPES` (case-insensitive) -> "unknown kv_cache type '<value>'"
    /// - port, when set: not 0 -> "port must not be 0"
    /// - temperature, when set: 0.0..=2.0 -> "temperature must be between 0 and 2"
    pub fn validate(&self) -> Vec<String> {
        let mut errors = Vec::new();

        if self.name.is_empty() {
            errors.push("name is required".into());
        } else if !self.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
            errors.push("name may only contain letters, digits, '-', '_' and '.'".into());
        }

        if self.model.trim().is_empty() {
            errors.push("model is required".into());
        }

        if !(512..=2_097_152).contains(&self.context) {
            errors.push("context must be between 512 and 2097152 tokens".into());
        }

        if !(1..=64).contains(&self.parallel) {
            errors.push("parallel must be between 1 and 64".into());
        }

        if let Some(ref kv) = self.kv_cache {
            if !KV_CACHE_TYPES.iter().any(|t| t.eq_ignore_ascii_case(kv)) {
                errors.push(format!("unknown kv_cache type '{}'", kv));
            }
        }

        if let Some(port) = self.port {
            if port == 0 {
                errors.push("port must not be 0".into());
            }
        }

        if let Some(temp) = self.temperature {
            if !(0.0..=2.0).contains(&temp) {
                errors.push("temperature must be between 0 and 2".into());
            }
        }

        for key in self.env.keys() {
            if !valid_env_name(key) {
                errors.push(format!("environment variable name '{key}' may only contain letters, digits and '_', and must not start with a digit"));
            }
        }
        if let Some(b) = self.engine_build.as_deref().filter(|b| !b.trim().is_empty()) {
            if crate::engines::builds::layout(self.engine).is_none() {
                errors.push(format!("{} versions are not kept by Anvil, so engine_build cannot pin one", self.engine.display_name()));
            } else if b.contains('\0') {
                errors.push("engine_build must not contain a NUL character".into());
            }
        }
        if self.env.values().chain(self.args.iter()).any(|v| v.contains('\0')) {
            errors.push("arguments and environment values must not contain a NUL character".into());
        }

        errors
    }

    /// Total context to allocate: `context * parallel`.
    pub fn total_context(&self) -> u64 {
        self.context.saturating_mul(self.parallel as u64)
    }

    /// Arguments for `llama-server`, in this exact order:
    /// `-m <model_path> -c <total_context> -np <parallel> -ngl <all|0|n> --host 127.0.0.1 --port <port or 8080>`,
    /// then `-fa on|off` when flash_attention is set, then `-ctk <kv> -ctv <kv>` when kv_cache is set,
    /// then `--jinja`, then `--reasoning-budget 0` when thinking is Off, then `--temp <t>` when
    /// temperature is set, then each `[extra]` entry in key order: a key is used as given if it
    /// starts with `-`, otherwise prefixed with `--`; boolean true adds only the flag, false adds
    /// nothing; strings are passed as-is; other values use their TOML display (`20`, `0.5`).
    pub fn llama_server_args(&self, model_path: &str) -> Vec<String> {
        let mut args = Vec::new();

        // Base arguments
        args.extend_from_slice(&["-m".into(), model_path.into()]);
        args.extend_from_slice(&["-c".into(), self.total_context().to_string()]);
        args.extend_from_slice(&["-np".into(), self.parallel.to_string()]);

        // gpu_layers -> -ngl
        let ngl = match &self.gpu_layers {
            GpuLayers::Max => "all",
            GpuLayers::Off => "0",
            GpuLayers::Count(n) => &n.to_string(),
        };
        args.extend_from_slice(&["-ngl".into(), ngl.into()]);

        // Host and Port
        args.extend_from_slice(&["--host".into(), "127.0.0.1".into()]);
        let port = self.port.unwrap_or(8080);
        args.extend_from_slice(&["--port".into(), port.to_string()]);

        // flash_attention -> -fa on|off
        if let Some(fa) = self.flash_attention {
            args.extend_from_slice(&["-fa".into(), if fa { "on" } else { "off" }.into()]);
        }

        // kv_cache -> -ctk/-ctv
        if let Some(ref kv) = self.kv_cache {
            args.extend_from_slice(&["-ctk".into(), kv.clone()]);
            args.extend_from_slice(&["-ctv".into(), kv.clone()]);
        }

        // --jinja always present for llama-server in this context? The test shows it.
        args.push("--jinja".into());

        // thinking -> --reasoning-budget 0 if Off
        if matches!(self.thinking, Thinking::Off) {
            args.extend_from_slice(&["--reasoning-budget".into(), "0".into()]);
        }

        // temperature -> --temp <t>
        if let Some(temp) = self.temperature {
            args.extend_from_slice(&["--temp".into(), temp.to_string()]);
        }

        // extra entries in key order
        args.extend(self.extra_args());

        // raw arguments last, verbatim
        args.extend(self.args.iter().cloned());

        args
    }

    /// The `[extra]` table as command-line arguments, in key order: a key is used as given if it
    /// starts with `-`, otherwise prefixed with `--`; boolean true adds only the flag, false adds
    /// nothing; strings are passed as-is; other values use their TOML display (`20`, `0.5`).
    pub fn extra_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        for (key, value) in &self.extra {
            let arg_name = if key.starts_with('-') { key.clone() } else { format!("--{key}") };
            match value {
                toml::Value::Boolean(true) => args.push(arg_name),
                toml::Value::Boolean(false) => {}
                toml::Value::String(s) => args.extend([arg_name, s.clone()]),
                other => args.extend([arg_name, other.to_string()]),
            }
        }
        args
    }

    /// Arguments for `lms` (after the program name), in this exact order:
    /// `load <model> -c <total_context> --parallel <parallel> --gpu <max|off> --identifier <name> -y`.
    /// `--gpu` is omitted for `GpuLayers::Count` (lms takes a ratio, not a layer count).
    pub fn lms_load_args(&self) -> Vec<String> {
        let mut args = Vec::new();

        args.push("load".into());
        args.push(self.model.clone());
        args.extend_from_slice(&["-c".into(), self.total_context().to_string()]);
        args.extend_from_slice(&["--parallel".into(), self.parallel.to_string()]);

        match &self.gpu_layers {
            GpuLayers::Max => {
                args.extend_from_slice(&["--gpu".into(), "max".into()]);
            }
            GpuLayers::Off => {
                args.extend_from_slice(&["--gpu".into(), "off".into()]);
            }
            GpuLayers::Count(_) => {
                // omitted
            }
        }

        // A quick launch has no profile name worth showing: without `--identifier`, LM Studio
        // lists the model under its own key instead of "lmstudio-quick".
        if !is_quick_launch(&self.name) {
            args.extend_from_slice(&["--identifier".into(), self.name.clone()]);
        }
        args.push("-y".into());
        args.extend(self.args.iter().cloned());

        args
    }

    /// Extra JSON fields merged into every chat request made with this profile:
    /// Off -> `{"reasoning_effort":"none","chat_template_kwargs":{"enable_thinking":false}}`;
    /// On -> `{"chat_template_kwargs":{"enable_thinking":true}}`; Default -> `{}`.
    /// Plus `"temperature": t` when set.
    pub fn request_overrides(&self) -> serde_json::Value {
        let mut obj = serde_json::Map::new();

        match self.thinking {
            Thinking::Off => {
                obj.insert("reasoning_effort".into(), "none".into());
                let mut kwargs = serde_json::Map::new();
                kwargs.insert("enable_thinking".into(), false.into());
                obj.insert("chat_template_kwargs".into(), kwargs.into());
            }
            Thinking::On => {
                let mut kwargs = serde_json::Map::new();
                kwargs.insert("enable_thinking".into(), true.into());
                obj.insert("chat_template_kwargs".into(), kwargs.into());
            }
            Thinking::Default => {}
        }

        if let Some(temp) = self.temperature {
            obj.insert("temperature".into(), temp.into());
        }

        serde_json::Value::Object(obj)
    }
}

/// Environment variable names Anvil accepts: ASCII letters, digits and `_`, not starting with a digit.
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
/// a shell. Plain words stay as they are; anything else is wrapped in double quotes.
pub fn quote_arg(arg: &str) -> String {
    if !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=,+@%".contains(c)) {
        return arg.to_string();
    }
    format!("\"{}\"", arg.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Flags Anvil already sets from the profile's own fields, per engine, with the field's name.
fn managed_flags(engine: EngineKind) -> &'static [(&'static str, &'static str)] {
    match engine {
        EngineKind::LlamaCpp => &[
            ("-m", "model"),
            ("--model", "model"),
            ("-c", "context"),
            ("--ctx-size", "context"),
            ("-np", "parallel"),
            ("--parallel", "parallel"),
            ("-ngl", "GPU layers"),
            ("--n-gpu-layers", "GPU layers"),
            ("--gpu-layers", "GPU layers"),
            ("--host", "host"),
            ("--port", "port"),
            ("-fa", "flash attention"),
            ("--flash-attn", "flash attention"),
            ("-ctk", "KV cache"),
            ("--cache-type-k", "KV cache"),
            ("-ctv", "KV cache"),
            ("--cache-type-v", "KV cache"),
            ("--reasoning-budget", "thinking"),
            ("--temp", "temperature"),
        ],
        EngineKind::LmStudio => &[("-c", "context"), ("--context-length", "context"), ("--parallel", "parallel"), ("--gpu", "GPU layers"), ("--identifier", "name")],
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
    /// Things that work but may not do what was meant (a repeated managed flag, an engine that
    /// ignores raw arguments).
    pub warnings: Vec<String>,
    /// Problems that stop the profile from saving (`Profile::validate`).
    pub errors: Vec<String>,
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
    /// The command Anvil would run for this profile. `program` is the resolved executable (or
    /// `default_program`), `model_path` the GGUF file (llama.cpp) or run config (Strata) when it
    /// differs from `model`.
    pub fn command_preview(&self, program: &str, model_path: Option<&str>) -> CommandPreview {
        let args: Vec<String> = match self.engine {
            EngineKind::LlamaCpp => self.llama_server_args(model_path.unwrap_or(&self.model)),
            EngineKind::LmStudio => self.lms_load_args(),
            EngineKind::Ollama => vec!["serve".into()],
            EngineKind::Strata => {
                let parallel = (self.parallel > 1).then_some(self.parallel);
                crate::engines::strata::serve_args(model_path.unwrap_or(&self.model), self.port.unwrap_or(8080), parallel)
            }
            kind if crate::engines::launch::uses_launch_args(kind) => {
                crate::engines::launch::launch_args(kind, self, model_path.unwrap_or(&self.model)).map(|a| a.command_line()).unwrap_or_default()
            }
            _ => vec![],
        };
        let mut warnings = Vec::new();
        let managed = managed_flags(self.engine);
        for raw in &self.args {
            let flag = raw.split('=').next().unwrap_or(raw);
            if let Some((_, field)) = managed.iter().find(|(f, _)| *f == flag) {
                warnings.push(format!("{flag} is already set from the {field} field; the engine will likely use the last value"));
            }
        }
        let takes_raw = matches!(self.engine, EngineKind::LlamaCpp | EngineKind::LmStudio) || crate::engines::launch::uses_launch_args(self.engine);
        if !self.args.is_empty() && !takes_raw {
            warnings.push(format!("{} does not take raw arguments from Anvil; use environment variables instead", self.engine.display_name()));
        }
        if self.engine == EngineKind::LmStudio && !self.env.is_empty() {
            warnings.push("LM Studio's server belongs to LM Studio; environment variables only reach the lms command".into());
        }
        let env_map = if self.engine == EngineKind::Ollama { crate::engines::launch::ollama_env(self) } else { self.env.clone() };
        let env: Vec<(String, String)> = env_map.into_iter().collect();
        let line = std::iter::once(quote_arg(program)).chain(args.iter().map(|a| quote_arg(a))).collect::<Vec<_>>().join(" ");
        CommandPreview { program: program.to_string(), args, env, line, warnings, errors: self.validate() }
    }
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
            context: 16384,
            parallel: 2,
            gpu_layers: GpuLayers::Count(40),
            kv_cache: None,
            flash_attention: None,
            thinking: Thinking::On,
            port: None,
            temperature: None,
            extra: BTreeMap::new(),
            args: vec![],
            env: BTreeMap::new(),
            engine_build: None,
        }
    }

    #[test]
    fn toml_round_trip_and_defaults() {
        let p = Profile::from_toml(FULL).unwrap();
        assert_eq!(p.engine, EngineKind::LmStudio);
        assert_eq!(p.gpu_layers, GpuLayers::Max);
        assert_eq!(p.extra.len(), 4);
        let again = Profile::from_toml(&p.to_toml().unwrap()).unwrap();
        assert_eq!(p, again);
        let min = Profile::from_toml("name='a'\nengine='ollama'\nmodel='qwen3:8b'\n").unwrap();
        assert_eq!(min.context, 8192);
        assert_eq!(min.parallel, 1);
        assert_eq!(min.thinking, Thinking::Off);
        assert_eq!(min.gpu_layers, GpuLayers::Max);
        let n = Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ngpu_layers=12\n").unwrap();
        assert_eq!(n.gpu_layers, GpuLayers::Count(12));
        assert!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\ngpu_layers='lots'\n").is_err());
    }

    #[test]
    fn valid_profile_has_no_problems() {
        assert!(Profile::from_toml(FULL).unwrap().validate().is_empty());
        assert!(llama().validate().is_empty());
    }

    #[test]
    fn validation_messages() {
        let mut p = llama();
        p.name = "".into();
        p.model = "  ".into();
        p.context = 100;
        p.parallel = 0;
        p.kv_cache = Some("q3".into());
        p.port = Some(0);
        p.temperature = Some(3.0);
        assert_eq!(
            p.validate(),
            vec![
                "name is required",
                "model is required",
                "context must be between 512 and 2097152 tokens",
                "parallel must be between 1 and 64",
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
    fn llama_server_arguments() {
        let p = llama();
        assert_eq!(
            p.llama_server_args("C:/models/q.gguf"),
            vec!["-m", "C:/models/q.gguf", "-c", "32768", "-np", "2", "-ngl", "40", "--host", "127.0.0.1", "--port", "8080", "--jinja"]
        );
        let mut p = Profile::from_toml(FULL).unwrap();
        p.engine = EngineKind::LlamaCpp;
        assert_eq!(
            p.llama_server_args("/m.gguf"),
            vec![
                "-m", "/m.gguf", "-c", "131072", "-np", "4", "-ngl", "all", "--host", "127.0.0.1", "--port", "1235",
                "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0", "--jinja", "--reasoning-budget", "0", "--temp", "0",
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
    fn lms_arguments() {
        let p = Profile::from_toml(FULL).unwrap();
        assert_eq!(
            p.lms_load_args(),
            vec!["load", "qwen3.6-35b-a3b", "-c", "131072", "--parallel", "4", "--gpu", "max", "--identifier", "qwen36-32k-lmstudio", "-y"]
        );
        let mut c = llama();
        assert_eq!(c.lms_load_args(), vec!["load", "C:/models/q.gguf", "-c", "32768", "--parallel", "2", "--identifier", "llama-test", "-y"]);
        c.gpu_layers = GpuLayers::Off;
        assert!(c.lms_load_args().windows(2).any(|w| w == ["--gpu", "off"]));
    }

    #[test]
    fn quick_launch_names_never_become_a_model_identifier() {
        assert_eq!(quick_launch_name("lmstudio"), "lmstudio-quick");
        assert!(is_quick_launch("lmstudio-quick") && is_quick_launch("llamacpp-quick"));
        assert!(!is_quick_launch("my-quick") && !is_quick_launch("lmstudio") && !is_quick_launch("qwen36-lmstudio"));
        let mut q = Profile::from_toml(FULL).unwrap();
        q.name = quick_launch_name("lmstudio");
        let a = q.lms_load_args();
        assert!(!a.iter().any(|x| x == "--identifier" || x == "lmstudio-quick"), "{a:?}");
        assert_eq!(a.last().unwrap(), "-y");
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
    fn engine_build_pins_round_trip_and_only_for_kept_engines() {
        let mut p = llama();
        p.engine_build = Some("b11541".into());
        assert!(p.validate().is_empty());
        let text = p.to_toml().unwrap();
        assert!(text.contains("engine_build = \"b11541\""), "{text}");
        assert_eq!(Profile::from_toml(&text).unwrap().engine_build.as_deref(), Some("b11541"));
        assert_eq!(Profile::from_toml("name='a'\nengine='llamacpp'\nmodel='m'\n").unwrap().engine_build, None);
        p.engine = EngineKind::Ollama;
        assert_eq!(p.validate(), vec!["Ollama versions are not kept by Anvil, so engine_build cannot pin one"]);
        p.engine_build = Some(" ".into());
        assert!(p.validate().is_empty(), "a blank pin means no pin");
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
        for a in ["plain", "--x=1", "two words", "quote\"in", r"C:\a b\c.gguf", r"C:\m\a.gguf", ""] {
            assert_eq!(split_args(&quote_arg(a)).unwrap(), vec![a.to_string()], "{a}");
        }
        assert_eq!(quote_arg("C:/m/a.gguf"), "C:/m/a.gguf");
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

        let mut o = llama();
        o.engine = EngineKind::Ollama;
        o.args = vec!["--x".into()];
        let c = o.command_preview(default_program(EngineKind::Ollama), None);
        assert_eq!(c.line, "ollama serve");
        assert!(c.warnings.iter().any(|w| w.contains("does not take raw arguments")));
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
}
