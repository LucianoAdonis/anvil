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
//! [extra]                  # passed through to the engine verbatim
//! "--top-k" = 20
//! ```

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

        args.extend_from_slice(&["--identifier".into(), self.name.clone()]);
        args.push("-y".into());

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
}
