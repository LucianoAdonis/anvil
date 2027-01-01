//! What the engine reports about the loaded model at the start of a run, and where every setting
//! of a result came from.
//!
//! Sources: LM Studio `GET /api/v0/models/<id>`, Ollama `GET /api/ps`, llama.cpp (and servers
//! built on it) `GET /props`. Each read is best effort with a short timeout.
//!
//! Provenance: every setting a result describes (model, quant, context, slots, KV type, flash
//! attention, thinking) is recorded as reported by the engine, assumed from the profile the run
//! named (not verified), or unknown. Profile values live in `assumed` and never fill an engine
//! field: before 0.5.1 a "q8_0 KV" profile run against a server holding f16 produced, and could
//! share, a q8_0 result filed under the engine's source. When the engine reports a value that
//! differs from the profile, [`mismatches`] names it and the result is marked "settings not
//! verified".
//!
//! What each engine reports: llama.cpp `/props` gives the model file, its quant (from the file
//! name), the context per slot and the slot count, but not the KV cache type or flash attention.
//! For a llama-server on this machine Anvil reads those two from the server's own command line
//! (`-ctk`/`-ctv`, `-fa`), found by its `--port`; a split GGUF is named without its shard suffix;
//! LM Studio gives the quant and the loaded context; Ollama gives the quant and the context per
//! request. Everything else stays assumed or unknown.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::profiles::{Profile, Thinking};

/// Where one setting's value came from.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provenance {
    /// The engine reported it (for thinking: the responses showed it).
    Engine,
    /// The profile the run named says so: assumed, not verified.
    Profile,
    /// Neither the engine nor a profile said.
    Unknown,
}

/// The settings a result describes, in display order (the keys of `EngineSnapshot::provenance`).
pub const SETTINGS: [&str; 7] = ["model", "quant", "context", "slots", "kv_type", "flash_attention", "thinking"];

/// Setting values from one source; absent means that source did not say.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SettingValues {
    /// A model id or file name, never a path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quant: Option<String>,
    /// Context per slot, in tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parallel: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<bool>,
    /// "off" or "on"; a profile that leaves thinking to the engine says nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
}

impl SettingValues {
    pub fn is_empty(&self) -> bool {
        self == &SettingValues::default()
    }

    /// What a profile asks for: the model as its file name (never the folder), the quant read from
    /// a GGUF file name, context per slot, slots, KV type, flash attention and thinking.
    pub fn from_profile(p: &Profile) -> SettingValues {
        let model = super::runner::public_model_id(p.model.trim());
        SettingValues {
            quant: crate::hf::gguf_quant(&model),
            model: (!model.is_empty()).then_some(model),
            context: p.context.filter(|c| *c > 0),
            parallel: p.parallel.filter(|n| *n > 0),
            kv_type: p.kv_cache.clone().map(|k| k.trim().to_string()).filter(|k| !k.is_empty()),
            flash_attention: p.flash_attention,
            thinking: match p.thinking {
                Thinking::Off => Some("off".into()),
                Thinking::On => Some("on".into()),
                Thinking::Default => None,
            },
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct EngineSnapshot {
    /// Where the engine values came from: "lmstudio-api", "ollama-ps", "llamacpp-props",
    /// "basalt-props" (Basalt's `/props` and `/v1/models`), "magnitude-models", or
    /// "none" when the engine reported nothing. Results from before 0.5.1 may say "profile".
    pub source: String,
    /// Quantization label (`Q4_K_M`, `UD-Q4_K_XL`, `Q8_0`, `MXFP4`), as the engine reported it.
    #[serde(default)]
    pub quant: Option<String>,
    /// Context the model is loaded with, in tokens, as the engine reported it (per slot for
    /// llama.cpp and Ollama, the loaded total for LM Studio).
    #[serde(default)]
    pub context: Option<u64>,
    /// KV cache type (`f16`, `q8_0`), when the engine reports it.
    #[serde(default)]
    pub kv_type: Option<String>,
    /// Parallel slots the server reports.
    #[serde(default)]
    pub parallel: Option<u32>,
    /// The model the engine says it serves: an id or a file name, never a path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<bool>,
    /// What the profile the run named says for settings the engine did not report: assumed, not
    /// verified. Never copied into the engine fields above.
    #[serde(default, skip_serializing_if = "SettingValues::is_empty")]
    pub assumed: SettingValues,
    /// Per setting (see [`SETTINGS`]): engine, profile or unknown. Empty in results recorded
    /// before 0.5.1, whose values may have come from the profile.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub provenance: BTreeMap<String, Provenance>,
}

impl EngineSnapshot {
    fn is_empty(&self) -> bool {
        self.quant.is_none() && self.context.is_none() && self.kv_type.is_none() && self.parallel.is_none() && self.model.is_none() && self.flash_attention.is_none()
    }

    /// Where `setting` came from; `None` for results recorded before provenance existed.
    pub fn provenance_of(&self, setting: &str) -> Option<Provenance> {
        self.provenance.get(setting).copied()
    }

    /// A value the engine reported, never one assumed from a profile. Results from before
    /// provenance existed count as reported (that is what they claimed).
    pub fn reported_context(&self) -> Option<u64> {
        self.reported("context").then_some(self.context).flatten()
    }

    pub fn reported_parallel(&self) -> Option<u32> {
        self.reported("slots").then_some(self.parallel).flatten()
    }

    pub fn reported_kv_type(&self) -> Option<String> {
        self.reported("kv_type").then(|| self.kv_type.clone()).flatten()
    }

    fn reported(&self, setting: &str) -> bool {
        match self.provenance_of(setting) {
            Some(p) => p == Provenance::Engine,
            None => self.source != "profile",
        }
    }
}

/// LM Studio `/api/v0/models/<id>` (one model) or `/api/v0/models` (a list: the entry for `model`).
pub fn parse_lmstudio(v: &serde_json::Value, model: &str) -> Option<EngineSnapshot> {
    let m = match v.get("data").and_then(|d| d.as_array()) {
        Some(list) => list.iter().find(|m| m.get("id").and_then(|i| i.as_str()) == Some(model))?,
        None => v,
    };
    let s = EngineSnapshot {
        source: "lmstudio-api".into(),
        quant: m.get("quantization").and_then(|q| q.as_str()).map(str::to_string),
        context: m.get("loaded_context_length").and_then(|c| c.as_u64()),
        model: m.get("id").and_then(|i| i.as_str()).map(super::runner::public_model_id),
        ..Default::default()
    };
    (s.quant.is_some() || s.context.is_some()).then_some(s)
}

/// Ollama `/api/ps`: the running entry for `model` (by name or model, `:latest` optional).
pub fn parse_ollama_ps(v: &serde_json::Value, model: &str) -> Option<EngineSnapshot> {
    let norm = |s: &str| s.trim_end_matches(":latest").to_string();
    let want = norm(model);
    let m = v.get("models")?.as_array()?.iter().find(|m| {
        ["name", "model"].iter().any(|k| m.get(*k).and_then(|x| x.as_str()).map(norm).as_deref() == Some(want.as_str()))
    })?;
    let s = EngineSnapshot {
        source: "ollama-ps".into(),
        quant: m.pointer("/details/quantization_level").and_then(|q| q.as_str()).map(str::to_string),
        context: m.get("context_length").and_then(|c| c.as_u64()),
        model: m.get("name").or_else(|| m.get("model")).and_then(|x| x.as_str()).map(str::to_string),
        ..Default::default()
    };
    (s.quant.is_some() || s.context.is_some()).then_some(s)
}

/// llama.cpp `/props`: context per slot from `default_generation_settings.n_ctx`, slots from
/// `total_slots`, the model file and its quant from `model_path` (the file name only).
pub fn parse_llamacpp_props(v: &serde_json::Value) -> Option<EngineSnapshot> {
    let context = v.pointer("/default_generation_settings/n_ctx").and_then(|c| c.as_u64()).filter(|c| *c > 0);
    let parallel = v.get("total_slots").and_then(|c| c.as_u64()).map(|c| c as u32).filter(|c| *c > 0);
    let file = v
        .get("model_path")
        .and_then(|p| p.as_str())
        .map(|p| super::runner::public_model_id(&p.replace('\\', "/")))
        .filter(|f| !f.is_empty());
    let quant = file.as_deref().and_then(crate::hf::gguf_quant);
    let file = file.map(|f| without_shard(&f));
    let s = EngineSnapshot { source: "llamacpp-props".into(), quant, context, parallel, model: file, ..Default::default() };
    (!s.is_empty()).then_some(s)
}

/// A split GGUF's first shard (`X-UD-Q4_K_XL-00001-of-00003.gguf`) named as the whole model
/// (`X-UD-Q4_K_XL.gguf`). Other names are returned as they are.
pub fn without_shard(file: &str) -> String {
    let lower = file.to_ascii_lowercase();
    let Some(stem) = lower.strip_suffix(".gguf") else { return file.to_string() };
    let parts: Vec<&str> = stem.rsplitn(4, '-').collect();
    let digits = |p: &str| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit());
    if parts.len() == 4 && digits(parts[0]) && parts[1] == "of" && digits(parts[2]) {
        let cut = parts[0].len() + parts[1].len() + parts[2].len() + 3;
        return format!("{}{}", &file[..stem.len() - cut], &file[stem.len()..]);
    }
    file.to_string()
}

/// KV cache type and flash attention as a llama-server command line sets them. The cache is
/// `f16` when neither `-ctk` nor `-ctv` is given (llama.cpp's default), one type when K and V
/// match, else `K/V` (`q8_0/q4_0`). Flash attention is known only when set to on or off
/// (`auto`, the default in current builds, stays unknown); a bare `-fa` (older builds) is on.
pub fn llamacpp_cmdline_settings(args: &[String]) -> (Option<String>, Option<bool>) {
    let value = |names: &[&str]| -> Option<String> {
        let mut found = None;
        for (i, a) in args.iter().enumerate() {
            if let Some((k, v)) = a.split_once('=') {
                if names.contains(&k) {
                    found = Some(v.to_string());
                }
            } else if names.contains(&a.as_str()) {
                found = Some(args.get(i + 1).filter(|n| !n.starts_with('-')).cloned().unwrap_or_default());
            }
        }
        found
    };
    let k = value(&["-ctk", "--cache-type-k"]).filter(|v| !v.is_empty());
    let v = value(&["-ctv", "--cache-type-v"]).filter(|v| !v.is_empty());
    let kv = match (k, v) {
        (None, None) => "f16".to_string(),
        (k, v) => {
            let (k, v) = (k.unwrap_or_else(|| "f16".into()), v.unwrap_or_else(|| "f16".into()));
            if k.eq_ignore_ascii_case(&v) { k } else { format!("{k}/{v}") }
        }
    };
    let fa = match value(&["-fa", "--flash-attn"]).map(|v| v.to_ascii_lowercase()) {
        None => None,
        Some(v) if v.is_empty() || v == "on" || v == "true" || v == "1" => Some(true),
        Some(v) if v == "off" || v == "false" || v == "0" => Some(false),
        Some(_) => None,
    };
    (Some(kv), fa)
}

/// The port a llama-server command line listens on (`--port`, default 8080).
pub fn llamacpp_cmdline_port(args: &[String]) -> u16 {
    let mut port = 8080;
    for (i, a) in args.iter().enumerate() {
        if let Some(v) = a.strip_prefix("--port=") {
            port = v.parse().unwrap_or(port);
        } else if a == "--port" {
            port = args.get(i + 1).and_then(|v| v.parse().ok()).unwrap_or(port);
        }
    }
    port
}

/// The command line of the llama-server process on this machine that serves `base_url`'s port.
/// `None` for a server elsewhere, a router (its models run in child processes with their own
/// ports) or when no single process matches.
fn local_llama_server_args(base_url: &str) -> Option<Vec<String>> {
    let url = reqwest::Url::parse(base_url).ok()?;
    let host = url.host_str()?;
    if !matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1" | "0.0.0.0") {
        return None;
    }
    let port = url.port_or_known_default()?;
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut sys = System::new().ok()?;
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    let found: Vec<Vec<String>> = sys
        .processes()
        .values()
        .filter(|p| p.name().to_string_lossy().to_ascii_lowercase().starts_with("llama-server"))
        .map(|p| p.cmd().iter().map(|a| a.to_string_lossy().to_string()).collect::<Vec<_>>())
        .filter(|args| llamacpp_cmdline_port(args) == port && !args.iter().any(|a| a == "--models-preset" || a == "--models-dir"))
        .collect();
    (found.len() == 1).then(|| found.into_iter().next()).flatten()
}

/// The weight format in a `.basalt` pack's file name: from the first format word to the end
/// (`Qwen4-35B-A3B-NVFP4.basalt` gives `NVFP4`, `Qwen3.8-FN-NVFP4-DQ6_K.basalt` gives
/// `NVFP4-DQ6_K`, `Gemma-4-31B-it-NVFP4-F8.basalt` gives `NVFP4-F8`). Packs converted from
/// GGUF keep their GGUF quant (`...-UD-IQ1_M.basalt` gives `UD-IQ1_M`).
pub fn basalt_pack_quant(file: &str) -> Option<String> {
    let name = file.rsplit(['/', '\\']).next().unwrap_or(file);
    let stem = name.strip_suffix(".basalt").or_else(|| name.strip_suffix(".BASALT"))?;
    if let Some(q) = crate::hf::gguf_quant(&format!("{stem}.gguf")) {
        return Some(q);
    }
    const FORMATS: [&str; 9] = ["NVFP4", "MXFP4", "MXFP8", "FP8", "F8", "BF16", "INT8", "EXL3", "STQ"];
    let parts: Vec<&str> = stem.split('-').collect();
    let at = parts.iter().position(|p| FORMATS.contains(&p.to_ascii_uppercase().as_str()))?;
    Some(parts[at..].join("-"))
}

/// Magnitude: the model's id and the context it is served with, from `/v1/models`.
pub fn parse_magnitude(models: &serde_json::Value, model: &str) -> Option<EngineSnapshot> {
    let m = models.get("data")?.as_array()?.iter().find(|m| m.get("id").and_then(|i| i.as_str()) == Some(model))?;
    Some(EngineSnapshot {
        source: "magnitude-models".into(),
        model: Some(super::runner::public_model_id(model)),
        context: m.get("context_length").and_then(|c| c.as_u64()).filter(|c| *c > 0),
        ..Default::default()
    })
}

/// Basalt: `/props` as llama.cpp's (context per slot, slots, the pack file), the quant from the
/// pack's name, and the KV cache type from the model's `basalt.kv` in `/v1/models` (Basalt 0.9.0).
pub fn parse_basalt(props: &serde_json::Value, models: Option<&serde_json::Value>, model: &str) -> Option<EngineSnapshot> {
    let mut s = parse_llamacpp_props(props).unwrap_or_default();
    s.source = "basalt-props".into();
    s.quant = s.model.as_deref().and_then(basalt_pack_quant);
    let entries = models.and_then(|v| v.get("data")).and_then(|d| d.as_array());
    let entry = entries.and_then(|list| {
        list.iter()
            .find(|m| m.get("id").and_then(|i| i.as_str()) == Some(model))
            .or_else(|| (list.len() == 1).then(|| &list[0]))
    });
    s.kv_type = entry.and_then(|m| m.pointer("/basalt/kv")).and_then(|k| k.as_str()).map(str::to_string);
    if s.context.is_none() {
        s.context = entry.and_then(|m| m.get("context_length")).and_then(|c| c.as_u64()).filter(|c| *c > 0);
    }
    (!s.is_empty()).then_some(s)
}

async fn get_json(client: &reqwest::Client, url: &str, api_key: Option<&str>) -> Option<serde_json::Value> {
    let send = || {
        let mut req = client.get(url).timeout(Duration::from_secs(3));
        if let Some(k) = api_key {
            req = req.bearer_auth(k);
        }
        req.send()
    };
    // One more try when the first never got an answer (a refused or just-closed connection).
    let r = match send().await {
        Ok(r) => r,
        Err(_) => {
            tokio::time::sleep(Duration::from_millis(250)).await;
            send().await.ok()?
        }
    };
    if !r.status().is_success() {
        return None;
    }
    r.json().await.ok()
}

/// Read the engine's state for `model`. `None` when the engine says nothing useful.
pub async fn read(client: &reqwest::Client, base_url: &str, engine: EngineKind, model: &str, api_key: Option<&str>) -> Option<EngineSnapshot> {
    let base = base_url.trim_end_matches('/').trim_end_matches("/v1");
    match engine {
        EngineKind::LmStudio => {
            let one = get_json(client, &format!("{base}/api/v0/models/{model}"), api_key).await;
            match one.as_ref().and_then(|v| parse_lmstudio(v, model)) {
                Some(s) => Some(s),
                None => parse_lmstudio(&get_json(client, &format!("{base}/api/v0/models"), api_key).await?, model),
            }
        }
        EngineKind::Ollama => parse_ollama_ps(&get_json(client, &format!("{base}/api/ps"), api_key).await?, model),
        // Only the context: Magnitude reports no quant, slots or KV type over its public API.
        EngineKind::Magnitude => parse_magnitude(&get_json(client, &format!("{base}/v1/models"), api_key).await?, model),
        EngineKind::Basalt => {
            let props = get_json(client, &format!("{base}/props"), api_key).await?;
            let models = get_json(client, &format!("{base}/v1/models"), api_key).await;
            parse_basalt(&props, models.as_ref(), model)
        }
        _ => {
            let props = get_json(client, &format!("{base}/props"), api_key).await?;
            // A llama.cpp router's own /props describes no model (`model_path` "none", n_ctx 0):
            // ask for the measured model's own, without loading it.
            if props.get("role").and_then(|r| r.as_str()) == Some("router") {
                let url = crate::engines::router::model_url(base, "props", model);
                return parse_llamacpp_props(&get_json(client, &url, api_key).await?);
            }
            let mut s = parse_llamacpp_props(&props)?;
            if engine == EngineKind::LlamaCpp
                && let Some(args) = local_llama_server_args(base_url)
            {
                (s.kv_type, s.flash_attention) = llamacpp_cmdline_settings(&args);
            }
            Some(s)
        }
    }
}

/// Record where every setting came from: engine values stay as the engine reported them, what
/// the profile says about the others goes to `assumed` (not verified), the rest is unknown.
/// Thinking starts as assumed or unknown; once the responses show it, the result marks it as
/// reported (see `BenchResult::check_engine_state`).
pub fn with_provenance(snap: Option<EngineSnapshot>, profile: Option<&Profile>) -> EngineSnapshot {
    let mut s = snap.unwrap_or_else(|| EngineSnapshot { source: "none".into(), ..Default::default() });
    let want = profile.map(SettingValues::from_profile).unwrap_or_default();
    let mut assumed = SettingValues::default();
    let mut prov = BTreeMap::new();
    let mut put = |key: &str, engine: bool, profile: bool| {
        let p = if engine {
            Provenance::Engine
        } else if profile {
            Provenance::Profile
        } else {
            Provenance::Unknown
        };
        prov.insert(key.to_string(), p);
        !engine && profile
    };
    if put("model", s.model.is_some(), want.model.is_some()) {
        assumed.model = want.model.clone();
    }
    if put("quant", s.quant.is_some(), want.quant.is_some()) {
        assumed.quant = want.quant.clone();
    }
    if put("context", s.context.is_some(), want.context.is_some()) {
        assumed.context = want.context;
    }
    if put("slots", s.parallel.is_some(), want.parallel.is_some()) {
        assumed.parallel = want.parallel;
    }
    if put("kv_type", s.kv_type.is_some(), want.kv_type.is_some()) {
        assumed.kv_type = want.kv_type.clone();
    }
    if put("flash_attention", s.flash_attention.is_some(), want.flash_attention.is_some()) {
        assumed.flash_attention = want.flash_attention;
    }
    if put("thinking", false, want.thinking.is_some()) {
        assumed.thinking = want.thinking.clone();
    }
    s.assumed = assumed;
    s.provenance = prov;
    s
}

/// One setting the engine reported differently from the profile the run named.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SettingMismatch {
    /// One of [`SETTINGS`].
    pub setting: String,
    /// What the profile asks for, as display text (a model as its file name, never a path).
    pub profile: String,
    /// What the engine reported.
    pub engine: String,
}

impl SettingMismatch {
    /// "slots: profile 4, engine 1".
    pub fn text(&self) -> String {
        format!("{}: profile {}, engine {}", label(&self.setting), self.profile, self.engine)
    }
}

/// A setting key as people read it.
pub fn label(setting: &str) -> &str {
    match setting {
        "kv_type" => "KV cache",
        "flash_attention" => "flash attention",
        other => other,
    }
}

fn model_key(s: &str) -> String {
    let base = without_shard(s.trim().rsplit(['/', '\\']).next().unwrap_or(s)).to_ascii_lowercase();
    let base = base.strip_suffix(":latest").unwrap_or(&base).to_string();
    base.strip_suffix(".gguf").unwrap_or(&base).to_string()
}

fn quant_key(q: &str) -> String {
    let q = q.trim().to_ascii_uppercase();
    q.strip_prefix("UD-").unwrap_or(&q).to_string()
}

fn on_off(b: bool) -> String {
    if b { "on".into() } else { "off".into() }
}

/// Settings the engine reported differently from `p`. A setting the engine did not report never
/// counts: it stays assumed or unknown. The model matches the profile's model file or key, or
/// its name (LM Studio lists a model loaded with `--identifier` under the profile name). Context
/// matches the profile's context per slot or its total, since engines report one or the other.
/// Thinking compares the profile's off or on with what the responses showed (`observed`).
pub fn mismatches(s: &EngineSnapshot, p: &Profile, observed: Option<&str>) -> Vec<SettingMismatch> {
    let want = SettingValues::from_profile(p);
    let mut out = Vec::new();
    let mut push = |setting: &str, profile: String, engine: String| out.push(SettingMismatch { setting: setting.into(), profile, engine });
    if let (Some(e), Some(w)) = (&s.model, &want.model) {
        let names = [model_key(w), model_key(&p.name)];
        if !names.contains(&model_key(e)) {
            push("model", w.clone(), e.clone());
        }
    }
    if let (Some(e), Some(w)) = (&s.quant, &want.quant) {
        if quant_key(e) != quant_key(w) {
            push("quant", w.clone(), e.clone());
        }
    }
    if let (Some(e), Some(w)) = (s.context, want.context) {
        let total = p.total_context().unwrap_or(w);
        if e != w && e != total {
            let shown = if p.parallel.unwrap_or(1) > 1 { format!("{w} per slot ({total} in all)") } else { w.to_string() };
            push("context", shown, e.to_string());
        }
    }
    if let (Some(e), Some(w)) = (s.parallel, want.parallel) {
        if e != w {
            push("slots", w.to_string(), e.to_string());
        }
    }
    if let (Some(e), Some(w)) = (&s.kv_type, &want.kv_type) {
        if !e.trim().eq_ignore_ascii_case(w.trim()) {
            push("kv_type", w.clone(), e.clone());
        }
    }
    if let (Some(e), Some(w)) = (s.flash_attention, want.flash_attention) {
        if e != w {
            push("flash_attention", on_off(w), on_off(e));
        }
    }
    if let (Some(o), Some(w)) = (observed, &want.thinking) {
        let differs = match w.as_str() {
            "off" => o == "on" || o == "mixed",
            "on" => o == "off",
            _ => false,
        };
        if differs {
            push("thinking", w.clone(), format!("{o} (seen in the responses)"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn profile(extra: &str) -> Profile {
        Profile::from_toml(&format!("name='q8-kv'\nengine='llamacpp'\nmodel='C:\\\\models\\\\Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf'\n{extra}")).unwrap()
    }

    #[test]
    fn lmstudio_loaded_model() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/lmstudio_api_v0_models.json")).unwrap();
        let s = parse_lmstudio(&v, "qwen3.6-35b-a3b").unwrap();
        assert_eq!((s.quant.as_deref(), s.context, s.model.as_deref()), (Some("Q4_K_M"), Some(32768), Some("qwen3.6-35b-a3b")));
        let one = json!({"id": "x", "quantization": "Q8_0", "loaded_context_length": 8192});
        assert_eq!(parse_lmstudio(&one, "x").unwrap().quant.as_deref(), Some("Q8_0"));
        assert!(parse_lmstudio(&v, "missing").is_none());
    }

    #[test]
    fn ollama_running_model() {
        let v = json!({"models": [{"name": "qwen3:8b", "model": "qwen3:8b", "details": {"quantization_level": "Q4_K_M"}, "context_length": 4096}]});
        let s = parse_ollama_ps(&v, "qwen3:8b").unwrap();
        assert_eq!((s.quant.as_deref(), s.context, s.model.as_deref()), (Some("Q4_K_M"), Some(4096), Some("qwen3:8b")));
        assert!(parse_ollama_ps(&json!({"models": []}), "qwen3:8b").is_none());
        let latest = json!({"models": [{"name": "llama3:latest", "details": {"quantization_level": "Q8_0"}}]});
        assert!(parse_ollama_ps(&latest, "llama3").is_some());
    }

    #[test]
    fn llamacpp_props() {
        let v = json!({"default_generation_settings": {"n_ctx": 65536}, "total_slots": 4, "model_path": "C:\\ai\\models\\Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"});
        let s = parse_llamacpp_props(&v).unwrap();
        assert_eq!((s.quant.as_deref(), s.context, s.parallel), (Some("UD-Q4_K_XL"), Some(65536), Some(4)));
        assert_eq!(s.model.as_deref(), Some("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"), "the file name, never the folder");
        assert_eq!((s.kv_type.as_deref(), s.flash_attention), (None, None), "/props reports neither");
        assert!(parse_llamacpp_props(&json!({})).is_none());
        // A real llamafile answer has the same shape.
        let real: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/engines/llamafile_props.json")).unwrap();
        let s = parse_llamacpp_props(&real).unwrap();
        assert_eq!((s.model.as_deref(), s.parallel, s.context), (Some("Qwen3.5-4B-Q4_K_M.gguf"), Some(1), Some(8192)));
    }

    #[test]
    fn split_gguf_is_named_without_its_shard() {
        assert_eq!(without_shard("Nemo-95B-UD-Q4_K_XL-00001-of-00002.gguf"), "Nemo-95B-UD-Q4_K_XL.gguf");
        assert_eq!(without_shard("qwen-Q4_K_M.gguf"), "qwen-Q4_K_M.gguf");
        assert_eq!(without_shard("x-of-2.gguf"), "x-of-2.gguf");
        assert_eq!(without_shard("model.basalt"), "model.basalt");
        let s = parse_llamacpp_props(&json!({"total_slots": 1, "model_path": "E:\\m\\Nemo-95B-UD-Q4_K_XL-00001-of-00002.gguf"})).unwrap();
        assert_eq!(s.model.as_deref(), Some("Nemo-95B-UD-Q4_K_XL.gguf"));
        assert_eq!(s.quant.as_deref(), Some("UD-Q4_K_XL"));
        // A profile that names the first shard still matches.
        let p = Profile::from_toml("name='nemo'\nengine='llamacpp'\nmodel='E:/m/Nemo-95B-UD-Q4_K_XL-00001-of-00002.gguf'\n").unwrap();
        assert!(mismatches(&s, &p, None).iter().all(|m| m.setting != "model"));
    }

    #[test]
    fn llama_server_command_line_gives_kv_and_flash_attention() {
        let a = |s: &str| s.split_whitespace().map(String::from).collect::<Vec<_>>();
        assert_eq!(llamacpp_cmdline_settings(&a("llama-server -m x.gguf -fa on -ctk q8_0 -ctv q8_0")), (Some("q8_0".into()), Some(true)));
        assert_eq!(llamacpp_cmdline_settings(&a("llama-server -m x.gguf")), (Some("f16".into()), None));
        assert_eq!(llamacpp_cmdline_settings(&a("llama-server --flash-attn off --cache-type-k q8_0 -ctv q4_0")), (Some("q8_0/q4_0".into()), Some(false)));
        assert_eq!(llamacpp_cmdline_settings(&a("llama-server -fa -ctk q8_0")), (Some("q8_0/f16".into()), Some(true)));
        assert_eq!(llamacpp_cmdline_settings(&a("llama-server -fa auto --cache-type-k=q4_0 --cache-type-v=q4_0")), (Some("q4_0".into()), None));
        assert_eq!(llamacpp_cmdline_port(&a("llama-server -m x.gguf")), 8080);
        assert_eq!(llamacpp_cmdline_port(&a("llama-server --port 8081 -m x.gguf")), 8081);
        assert_eq!(llamacpp_cmdline_port(&a("llama-server --port=9000")), 9000);
    }

    #[test]
    fn basalt_reports_its_pack_quant_and_kv_type() {
        // Basalt 0.9.0 on an RTX 5090: Qwen4-35B-A3B NVFP4 pack, --kv int8, 32K context.
        let props: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/engines/basalt_props.json")).unwrap();
        let models: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/engines/basalt_v1_models.json")).unwrap();
        let s = parse_basalt(&props, Some(&models), "qwen4").unwrap();
        assert_eq!(s.source, "basalt-props");
        assert_eq!(s.model.as_deref(), Some("Qwen4-35B-A3B-NVFP4.basalt"), "the file name, never the folder");
        assert_eq!((s.quant.as_deref(), s.kv_type.as_deref()), (Some("NVFP4"), Some("int8")));
        assert_eq!((s.context, s.parallel), (Some(32768), Some(1)));
        // Without /v1/models the rest still comes from /props.
        let s = parse_basalt(&props, None, "qwen4").unwrap();
        assert_eq!((s.quant.as_deref(), s.kv_type), (Some("NVFP4"), None));
    }

    #[test]
    fn magnitude_reports_the_served_context() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/engines/magnitude_v1_models.json")).unwrap();
        let s = parse_magnitude(&v, "local:qwen3.5-0.8b-q4_k_m:0129a39bb3b6").unwrap();
        assert_eq!((s.context, s.quant, s.source.as_str()), (Some(262_144), None, "magnitude-models"));
        assert!(parse_magnitude(&v, "another").is_none());
    }

    #[test]
    fn basalt_pack_names() {
        assert_eq!(basalt_pack_quant("Qwen4-35B-A3B-NVFP4.basalt").as_deref(), Some("NVFP4"));
        assert_eq!(basalt_pack_quant("Qwen4-35B-A3B-MXFP8.basalt").as_deref(), Some("MXFP8"));
        assert_eq!(basalt_pack_quant("Qwen3.8-FN-NVFP4-DQ6_K.basalt").as_deref(), Some("NVFP4-DQ6_K"));
        assert_eq!(basalt_pack_quant("Gemma-4-12B-it-F8.basalt").as_deref(), Some("F8"));
        assert_eq!(basalt_pack_quant("DeepSeek-V4.1-Flash-1017-UD-IQ1_M.basalt").as_deref(), Some("UD-IQ1_M"));
        assert_eq!(basalt_pack_quant("Qwen4-35B-A3B-STQ-3.000bpw-16GB.basalt").as_deref(), Some("STQ-3.000bpw-16GB"));
        assert_eq!(basalt_pack_quant("model.gguf"), None);
    }

    #[test]
    fn profile_values_are_assumed_never_filed_under_the_engine() {
        // llama.cpp reports context, slots and the model; the profile's KV type is only assumed.
        let engine = parse_llamacpp_props(&json!({"default_generation_settings": {"n_ctx": 32768}, "total_slots": 2, "model_path": "/m/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"}));
        let p = profile("context=32768\nparallel=2\nkv_cache='q8_0'\nflash_attention=true\n");
        let s = with_provenance(engine, Some(&p));
        assert_eq!(s.source, "llamacpp-props");
        assert_eq!(s.kv_type, None, "the profile's q8_0 must not appear as the engine's KV type");
        assert_eq!(s.assumed.kv_type.as_deref(), Some("q8_0"));
        assert_eq!(s.assumed.flash_attention, Some(true));
        assert_eq!(s.assumed.context, None, "reported by the engine, so not assumed");
        let prov = |k: &str| s.provenance_of(k).unwrap();
        assert_eq!(prov("context"), Provenance::Engine);
        assert_eq!(prov("slots"), Provenance::Engine);
        assert_eq!(prov("model"), Provenance::Engine);
        assert_eq!(prov("quant"), Provenance::Engine);
        assert_eq!(prov("kv_type"), Provenance::Profile);
        assert_eq!(prov("flash_attention"), Provenance::Profile);
        assert_eq!(prov("thinking"), Provenance::Profile);
        assert_eq!(s.provenance.len(), SETTINGS.len());
        assert_eq!(s.reported_kv_type(), None);
        assert_eq!(s.reported_context(), Some(32768));
    }

    #[test]
    fn unknown_stays_unknown() {
        // No engine report, no profile: everything is unknown, nothing is filled in.
        let s = with_provenance(None, None);
        assert_eq!(s.source, "none");
        assert!(s.assumed.is_empty());
        assert!(SETTINGS.iter().all(|k| s.provenance_of(k) == Some(Provenance::Unknown)));
        // A profile that leaves KV and flash attention to the engine assumes nothing about them.
        let lms = parse_lmstudio(&json!({"id": "qwen", "quantization": "Q4_K_M", "loaded_context_length": 8192}), "qwen");
        let p = Profile::from_toml("name='p'\nengine='lmstudio'\nmodel='qwen'\nthinking='default'\n").unwrap();
        let s = with_provenance(lms, Some(&p));
        assert_eq!(s.provenance_of("kv_type"), Some(Provenance::Unknown));
        assert_eq!(s.provenance_of("flash_attention"), Some(Provenance::Unknown));
        assert_eq!(s.provenance_of("thinking"), Some(Provenance::Unknown), "default thinking claims nothing");
        assert_eq!(s.provenance_of("slots"), Some(Provenance::Profile), "LM Studio does not report slots");
        assert_eq!(s.reported_parallel(), None);
    }

    #[test]
    fn mismatches_name_what_the_engine_contradicts() {
        let p = profile("context=32768\nparallel=4\nkv_cache='q8_0'\nthinking='off'\n");
        // The server runs another file, one slot, and a context matching neither interpretation.
        let s = with_provenance(
            parse_llamacpp_props(&json!({"default_generation_settings": {"n_ctx": 8192}, "total_slots": 1, "model_path": "/m/Llama-3.1-8B-Q8_0.gguf"})),
            Some(&p),
        );
        let m = mismatches(&s, &p, Some("off"));
        let keys: Vec<&str> = m.iter().map(|x| x.setting.as_str()).collect();
        assert_eq!(keys, ["model", "quant", "context", "slots"], "KV type is not reported, so it is not counted");
        assert_eq!(m[0].profile, "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", "never the profile's folder");
        assert_eq!(m[3].text(), "slots: profile 4, engine 1");
        assert!(m[2].profile.contains("per slot"));

        // Context per slot or in total both match; thinking forced on is a mismatch.
        let ok = with_provenance(
            parse_llamacpp_props(&json!({"default_generation_settings": {"n_ctx": 131072}, "total_slots": 4, "model_path": "/x/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"})),
            Some(&p),
        );
        assert!(mismatches(&ok, &p, Some("off")).is_empty());
        let forced = mismatches(&ok, &p, Some("mixed"));
        assert_eq!(forced.len(), 1);
        assert_eq!((forced[0].setting.as_str(), forced[0].profile.as_str()), ("thinking", "off"));

        // A KV type the engine does report is compared.
        let mut kv = ok.clone();
        kv.kv_type = Some("f16".into());
        assert_eq!(mismatches(&kv, &p, None).iter().map(|x| x.text()).collect::<Vec<_>>(), ["KV cache: profile q8_0, engine f16"]);
    }

    #[test]
    fn lm_studio_identifier_and_ollama_tags_match_their_profile() {
        let p = Profile::from_toml("name='qwen36-32k'\nengine='lmstudio'\nmodel='qwen3.6-35b-a3b'\ncontext=32768\n").unwrap();
        let by_name = with_provenance(parse_lmstudio(&json!({"id": "qwen36-32k", "quantization": "Q4_K_M", "loaded_context_length": 32768}), "qwen36-32k"), Some(&p));
        assert!(mismatches(&by_name, &p, None).is_empty());
        let other = with_provenance(parse_lmstudio(&json!({"id": "gemma-3-27b", "loaded_context_length": 4096}), "gemma-3-27b"), Some(&p));
        let m = mismatches(&other, &p, None);
        assert_eq!(m.iter().map(|x| x.setting.as_str()).collect::<Vec<_>>(), ["model", "context"]);
        let o = Profile::from_toml("name='o'\nengine='ollama'\nmodel='llama3'\ncontext=8192\n").unwrap();
        let ps = with_provenance(parse_ollama_ps(&json!({"models": [{"name": "llama3:latest", "details": {"quantization_level": "Q4_0"}, "context_length": 8192}]}), "llama3"), Some(&o));
        assert!(mismatches(&ps, &o, None).is_empty());
    }

    #[test]
    fn old_snapshots_still_read() {
        // 0.5.0 wrote no provenance and filled gaps from the profile.
        let old: EngineSnapshot = serde_json::from_value(json!({"source": "llamacpp-props", "quant": "Q4_K_M", "context": 8192, "kv_type": "q8_0", "parallel": 1})).unwrap();
        assert!(old.provenance.is_empty() && old.assumed.is_empty());
        assert_eq!(old.provenance_of("kv_type"), None);
        assert_eq!(old.reported_kv_type().as_deref(), Some("q8_0"), "it claimed to be reported");
        let from_profile: EngineSnapshot = serde_json::from_value(json!({"source": "profile", "context": 8192, "parallel": 2})).unwrap();
        assert_eq!((from_profile.reported_context(), from_profile.reported_parallel()), (None, None));
        let round: EngineSnapshot = serde_json::from_str(&serde_json::to_string(&with_provenance(None, Some(&profile("")))).unwrap()).unwrap();
        assert_eq!(round.provenance_of("model"), Some(Provenance::Profile));
    }

    #[tokio::test]
    async fn a_router_is_asked_for_the_measured_models_own_props() {
        // llama.cpp b11541 on Windows (2026-12-19): the router's own /props names no model, so a
        // routed run was saved with model "none" and quant, context and slots unknown.
        let base = crate::bench::testserver::serve_paths(|target, _| {
            let body = if target.starts_with("/props?") {
                assert!(target.contains("model=qwen-9b") && target.contains("autoload=false"), "{target}");
                json!({"model_path": "C:\\models\\Qwen3.5-9B-Q4_K_M.gguf", "total_slots": 1, "default_generation_settings": {"n_ctx": 16384}})
            } else {
                json!({"role": "router", "model_path": "none", "default_generation_settings": {"n_ctx": 0}})
            };
            (200, "application/json", body.to_string())
        });
        let s = read(&reqwest::Client::new(), &format!("{base}/v1"), EngineKind::LlamaCpp, "qwen-9b", None).await.unwrap();
        assert_eq!(s.model.as_deref(), Some("Qwen3.5-9B-Q4_K_M.gguf"));
        assert_eq!((s.quant.as_deref(), s.context, s.parallel), (Some("Q4_K_M"), Some(16384), Some(1)));
    }
}
