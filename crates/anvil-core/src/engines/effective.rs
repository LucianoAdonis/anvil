//! What a running engine actually applied, next to what its profile asked for: the "Applied"
//! list in the engine status panel, and LM Studio's "Reload with this profile".
//!
//! Sources, each read best effort (the network calls live in the app; everything here is pure):
//! - llama.cpp (and llamafile, KoboldCpp, which answer the same way) `GET /props`: context per
//!   slot (`default_generation_settings.n_ctx`), `total_slots`, the model file, vision, and the
//!   server's default samplers (`default_generation_settings.params`); `GET /slots`: each slot's
//!   context and whether it drafts. Checked against llama.cpp master
//!   (tools/server/server-context.cpp, `get_res_props` and `server_slot::to_json`) on 2026-12-06.
//! - llama.cpp's load log (the console of an engine Anvil started): GPU layers offloaded, the
//!   resolved flash attention, KV cache types, batch sizes, slots sharing one cache, and the
//!   memory each device got. Line formats from src/llama-context.cpp, src/llama-model.cpp and
//!   src/llama-kv-cache.cpp on 2026-12-06 (`n_ctx = `, `offloaded 49/49 layers to GPU`,
//!   `K (q8_0): ...`, `CUDA0 KV buffer size = ... MiB`).
//! - Ollama `GET /api/ps`: `size`, `size_vram` and `context_length` per loaded model.
//! - LM Studio `GET /api/v1/models`: `loaded_instances[].config` (`context_length`,
//!   `eval_batch_size`, `parallel`, `flash_attention`, `num_experts`,
//!   `offload_kv_cache_to_gpu`), and `GET /api/v0/models` (`loaded_context_length`) for older
//!   versions. LM Studio REST v1 docs (developer/rest/list, load, unload) read on 2026-12-05
//!   and again on 2026-12-06; the URLs are listed with the load code below.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::launch;
use super::EngineKind;
use crate::profiles::{CpuMoe, GpuLayers, Mmproj, Profile, Thinking};

/// How a setting compares with what was asked.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AppliedStatus {
    /// The engine reports what was asked (or chose it, when Auto was asked).
    Applied,
    /// The engine reports something else.
    Differs,
    /// The engine does not report it.
    Unknown,
    /// The engine has no way to take it from Anvil.
    NotApplied,
}

/// One row of the "Applied" list.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AppliedRow {
    pub setting: String,
    /// What the profile asked for ("32768", "Auto"); `None` for an engine Anvil did not start.
    pub asked: Option<String>,
    /// What the engine reports; `None` when it does not say.
    pub actual: Option<String>,
    pub status: AppliedStatus,
    /// The difference, or how Auto was resolved, in plain words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Memory the engine allocated, from its load log, in MiB.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Allocation {
    /// Weights on GPUs.
    pub model_gpu: f64,
    /// Weights in system memory (mapped or copied).
    pub model_host: f64,
    pub kv_gpu: f64,
    /// Recurrent state of hybrid models, on GPUs.
    pub state_gpu: f64,
    pub compute_gpu: f64,
}

impl Allocation {
    pub fn gpu_total(&self) -> f64 {
        self.model_gpu + self.kv_gpu + self.state_gpu + self.compute_gpu
    }
}

/// What an engine reports about the loaded model, gathered from any of the sources above.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Reported {
    /// What was read: `/props`, `/slots`, `load log`, `/api/ps`, `/api/v1/models`.
    pub sources: Vec<String>,
    /// The model's file name or id (never a full path).
    pub model: Option<String>,
    /// Context one request can use (llama.cpp's per-slot `n_ctx`, Ollama's `context_length`).
    pub context_per_slot: Option<u64>,
    /// The whole cache (llama.cpp's `n_ctx` in the log, LM Studio's `context_length`).
    pub context_total: Option<u64>,
    pub slots: Option<u32>,
    /// All slots share one cache.
    pub kv_unified: Option<bool>,
    /// Layers on the GPU, and of how many.
    pub gpu_layers: Option<(u32, u32)>,
    /// Share of the model in GPU memory, 0.0..=1.0 (Ollama).
    pub gpu_share: Option<f64>,
    pub flash_attention: Option<bool>,
    pub kv_k: Option<String>,
    pub kv_v: Option<String>,
    pub batch: Option<u32>,
    pub ubatch: Option<u32>,
    pub threads: Option<u32>,
    pub threads_batch: Option<u32>,
    pub experts: Option<u32>,
    /// LM Studio: the KV cache in GPU memory.
    pub kv_offload: Option<bool>,
    pub temperature: Option<f64>,
    pub top_k: Option<u32>,
    pub top_p: Option<f64>,
    pub min_p: Option<f64>,
    pub repeat_penalty: Option<f64>,
    /// Drafting (speculative decoding) is active.
    pub speculative: Option<bool>,
    /// A vision projector is loaded.
    pub vision: Option<bool>,
    pub memory: Option<Allocation>,
    /// llama.cpp's `--fit` shrank the context: from the model's maximum to this.
    #[serde(default)]
    pub fit_context: Option<(u64, u64)>,
    /// llama.cpp's `--fit` found everything fits and changed nothing.
    #[serde(default)]
    pub fit_unchanged: bool,
    /// Anvil read the engine's console (it started it), whatever the console said.
    #[serde(default)]
    pub log_read: bool,
}

/// The last part of a path (`C:\m\q.gguf` -> `q.gguf`).
pub fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

fn add_source(r: &mut Reported, s: &str) {
    if !r.sources.iter().any(|x| x == s) {
        r.sources.push(s.to_string());
    }
}

fn u32_of(v: Option<&Value>) -> Option<u32> {
    v.and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())
}

/// llama.cpp `GET /props` (also llamafile and KoboldCpp).
pub fn read_llama_props(v: &Value, r: &mut Reported) {
    let mut any = false;
    if let Some(n) = v.pointer("/default_generation_settings/n_ctx").and_then(Value::as_u64).filter(|n| *n > 0) {
        r.context_per_slot = Some(n);
        any = true;
    }
    if let Some(n) = u32_of(v.get("total_slots")).filter(|n| *n > 0) {
        r.slots = Some(n);
        any = true;
    }
    if let Some(p) = v.get("model_path").and_then(Value::as_str).filter(|p| !p.is_empty()) {
        r.model = Some(file_name(p));
    }
    if let Some(vis) = v.pointer("/modalities/vision").and_then(Value::as_bool) {
        r.vision = Some(vis);
    }
    if let Some(params) = v.pointer("/default_generation_settings/params").filter(|p| p.as_object().is_some_and(|o| !o.is_empty())) {
        r.temperature = params.get("temperature").and_then(Value::as_f64);
        r.top_k = u32_of(params.get("top_k"));
        r.top_p = params.get("top_p").and_then(Value::as_f64);
        r.min_p = params.get("min_p").and_then(Value::as_f64);
        r.repeat_penalty = params.get("repeat_penalty").and_then(Value::as_f64);
        if let Some(t) = params.get("speculative.types").and_then(Value::as_str) {
            r.speculative = Some(!t.is_empty() && t != "none");
        }
    }
    if any {
        add_source(r, "/props");
    }
}

/// llama.cpp `GET /slots`: the slot count, each slot's context and whether it drafts.
pub fn read_llama_slots(v: &Value, r: &mut Reported) {
    let Some(slots) = v.as_array().filter(|s| !s.is_empty()) else { return };
    r.slots = Some(slots.len() as u32);
    if let Some(n) = slots[0].get("n_ctx").and_then(Value::as_u64).filter(|n| *n > 0) {
        r.context_per_slot = Some(n);
    }
    if let Some(s) = slots[0].get("speculative").and_then(Value::as_bool) {
        r.speculative = Some(s);
    }
    add_source(r, "/slots");
}

/// The number after `key = ` in a line like `llama_context: n_ctx                 = 131072`.
fn value_after<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let i = line.find(key)?;
    let rest = line[i + key.len()..].trim_start();
    let rest = rest.strip_prefix('=')?.trim();
    Some(rest.split_whitespace().next().unwrap_or(""))
}

/// `CUDA0` in `load_tensors:        CUDA0 model buffer size = 20124.69 MiB`, with the MiB.
fn buffer(line: &str, kind: &str) -> Option<(String, f64)> {
    let i = line.find(kind)?;
    let device = line[..i].split_whitespace().last()?.trim_end_matches(':').to_string();
    let mib = line[i + kind.len()..].trim_start().strip_prefix('=')?.split_whitespace().next()?.parse().ok()?;
    Some((device, mib))
}

/// A device name that is system memory: `CPU`, `CPU_Mapped`, `CPU_REPACK`, `CUDA_Host`.
fn is_host(device: &str) -> bool {
    device.starts_with("CPU") || device.ends_with("_Host") || device.eq_ignore_ascii_case("host")
}

/// llama.cpp's load log (any lines around it, such as Anvil's own `[anvil]` lines, are skipped).
/// Only the last load counts when the log holds several.
///
/// Current builds (b12359, checked on 2026-12-06) print the load details only at log level 4
/// (`-lv 4`, see `flags::LlamaNames::trace_log`): `load_tensors:` (layers offloaded, model
/// buffers), `llama_context:` (context, slots, batch, `flash_attn = auto`), `llama_kv_cache:`,
/// `resolve_fused_ops: Flash Attention enabled` (what auto resolved to), `sched_reserve:`
/// (compute buffers) and `common_params_fit_impl:` (what `--fit` changed). At their default level
/// they keep one line, `load_model: initializing, n_slots = 4, n_ctx_slot = 231168, kv_unified =
/// 'true'`. Lines start with a timestamp and a level letter (`0.02.314.026 I srv ...`), which
/// does no harm: every match is on a substring.
pub fn read_llama_log(lines: &[String], r: &mut Reported) {
    // The last load: from its "loading model" line, else a little before its offload line.
    let loads: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| l.contains("load_model: loading model")).map(|(i, _)| i).collect();
    let start = loads
        .last()
        .copied()
        .or_else(|| lines.iter().rposition(|l| l.contains("load_tensors:") && l.contains("offloaded")).map(|i| i.saturating_sub(16)))
        .unwrap_or(0);
    let mut mem = Allocation::default();
    let mut any_mem = false;
    let mut any = false;
    // What --fit changed for that load ("context size reduced from 262144 to 231168 -> ...", or
    // "... no changes needed"), wherever it prints that next to the "loading model" line.
    let fit_from = if loads.len() >= 2 { loads[loads.len() - 2] + 1 } else { 0 };
    for l in lines[fit_from..].iter().map(String::as_str).filter(|l| l.contains("params_fit")) {
        if let Some(rest) = l.split("context size reduced from ").nth(1) {
            let mut nums = rest.split_whitespace().filter_map(|w| w.parse::<u64>().ok());
            if let (Some(from), Some(to)) = (nums.next(), nums.next()) {
                r.fit_context = Some((from, to));
                r.fit_unchanged = false;
                any = true;
            }
        } else if l.contains("no changes needed") {
            r.fit_unchanged = true;
            any = true;
        }
    }
    for line in &lines[start..] {
        let l = line.as_str();
        if l.contains("llama_context:") {
            if let Some(n) = value_after(l, "n_ctx ").and_then(|v| v.parse().ok()) {
                r.context_total = Some(n);
                any = true;
            }
            if let Some(n) = value_after(l, "n_ctx_seq ").and_then(|v| v.parse().ok()) {
                r.context_per_slot = Some(n);
            }
            if let Some(n) = value_after(l, "n_seq_max ").and_then(|v| v.parse().ok()) {
                r.slots = Some(n);
            }
            if let Some(n) = value_after(l, "n_batch ").and_then(|v| v.parse().ok()) {
                r.batch = Some(n);
            }
            if let Some(n) = value_after(l, "n_ubatch ").and_then(|v| v.parse().ok()) {
                r.ubatch = Some(n);
            }
            if let Some(v) = value_after(l, "kv_unified ") {
                r.kv_unified = Some(v.trim_matches('\'') == "true");
            }
            if let Some(v) = value_after(l, "flash_attn ") {
                match v {
                    "enabled" | "on" | "1" | "true" => r.flash_attention = Some(true),
                    "disabled" | "off" | "0" | "false" => r.flash_attention = Some(false),
                    _ => {}
                }
            }
        }
        // What flash attention "auto" resolved to: "Flash Attention enabled" (current builds print
        // it from resolve_fused_ops), or "Flash Attention was auto, set to enabled" (older ones).
        // "Flash Attention over K/V rows not supported, set to disabled" is about one kernel.
        if let Some(i) = l.find("Flash Attention") {
            let rest = &l[i + "Flash Attention".len()..];
            if !rest.trim_start().starts_with("over") {
                if rest.contains("disabled") {
                    r.flash_attention = Some(false);
                } else if rest.contains("enabled") {
                    r.flash_attention = Some(true);
                }
            }
        }
        // The one line current builds keep at their default log level.
        if l.contains("load_model: initializing,") {
            if let Some(n) = value_after(l, "n_slots ").and_then(|v| v.trim_end_matches(',').parse().ok()) {
                r.slots = Some(n);
                any = true;
            }
            if let Some(n) = value_after(l, "n_ctx_slot ").and_then(|v| v.trim_end_matches(',').parse().ok()) {
                r.context_per_slot = Some(n);
                any = true;
            }
            if let Some(v) = value_after(l, "kv_unified ") {
                r.kv_unified = Some(v.trim_end_matches(',').trim_matches('\'') == "true");
            }
        }
        if let Some((dev, mib)) = buffer(l, "compute buffer size") {
            if !is_host(&dev) {
                mem.compute_gpu += mib;
                any_mem = true;
            }
        }
        if let Some(i) = l.find("offloaded ").filter(|_| l.contains("layers to GPU")) {
            let frac = l[i + "offloaded ".len()..].split_whitespace().next().unwrap_or("");
            if let Some((a, b)) = frac.split_once('/') {
                if let (Ok(a), Ok(b)) = (a.parse(), b.parse()) {
                    r.gpu_layers = Some((a, b));
                    any = true;
                }
            }
        }
        if let Some((dev, mib)) = buffer(l, "model buffer size") {
            if is_host(&dev) {
                mem.model_host += mib;
            } else {
                mem.model_gpu += mib;
            }
            any_mem = true;
        }
        if let Some((dev, mib)) = buffer(l, "KV buffer size") {
            if !is_host(&dev) {
                mem.kv_gpu += mib;
                any_mem = true;
            }
        }
        if let Some((dev, mib)) = buffer(l, "RS buffer size") {
            if !is_host(&dev) {
                mem.state_gpu += mib;
                any_mem = true;
            }
        }
        if l.contains("llama_kv_cache:") && l.contains("K (") {
            let ty = |tag: &str| l.split(tag).nth(1).and_then(|s| s.split(')').next()).map(str::to_string);
            r.kv_k = ty("K (");
            r.kv_v = ty("V (");
        }
        if let Some(rest) = l.split("n_threads = ").nth(1) {
            r.threads = rest.split_whitespace().next().and_then(|v| v.trim_end_matches(',').parse().ok());
            r.threads_batch = rest.split("n_threads_batch = ").nth(1).and_then(|s| s.split(')').next()).and_then(|v| v.trim().parse().ok());
        }
        if l.contains("loaded multimodal model") {
            r.vision = Some(true);
        }
    }
    r.log_read = !lines.is_empty();
    if any_mem {
        r.memory = Some(mem);
    }
    if any || any_mem {
        add_source(r, "load log");
    }
}

/// Ollama `GET /api/ps`: the entry for `model` (by name, `:latest` optional), or the only one.
pub fn read_ollama_ps(v: &Value, model: Option<&str>, r: &mut Reported) {
    let Some(list) = v.get("models").and_then(Value::as_array) else { return };
    let norm = |s: &str| s.trim_end_matches(":latest").to_string();
    let entry = match model.map(norm) {
        Some(want) => list.iter().find(|m| ["name", "model"].iter().any(|k| m.get(*k).and_then(Value::as_str).map(norm).as_deref() == Some(want.as_str()))),
        None if list.len() == 1 => list.first(),
        None => None,
    };
    let Some(m) = entry else { return };
    r.model = m.get("name").and_then(Value::as_str).map(str::to_string);
    r.context_per_slot = m.get("context_length").and_then(Value::as_u64).filter(|c| *c > 0);
    let size = m.get("size").and_then(Value::as_u64).unwrap_or(0);
    let vram = m.get("size_vram").and_then(Value::as_u64);
    if let (Some(vram), true) = (vram, size > 0) {
        r.gpu_share = Some((vram as f64 / size as f64).clamp(0.0, 1.0));
    }
    add_source(r, "/api/ps");
}

/// "62% on GPU, the rest in RAM", the way `ollama ps` splits it.
pub fn gpu_share_text(share: f64) -> String {
    let pct = (share * 100.0).round() as u32;
    match pct {
        100 => "all on the GPU".into(),
        0 => "all in RAM (CPU)".into(),
        p => format!("{p}% on GPU, the rest in RAM"),
    }
}

/// LM Studio `GET /api/v1/models`: the loaded instance named `id` (an identifier such as the
/// profile name) or, failing that, the first loaded instance of the model whose key is `model`.
pub fn read_lmstudio_v1(v: &Value, id: Option<&str>, model: Option<&str>, r: &mut Reported) {
    let Some(models) = v.get("models").and_then(Value::as_array) else { return };
    let instances = models.iter().flat_map(|m| m.get("loaded_instances").and_then(Value::as_array).into_iter().flatten().map(move |i| (m, i)));
    let by_id = id.and_then(|want| instances.clone().find(|(_, i)| i.get("id").and_then(Value::as_str) == Some(want)));
    let by_model = || model.and_then(|want| instances.clone().find(|(m, i)| m.get("key").and_then(Value::as_str) == Some(want) || i.get("id").and_then(Value::as_str) == Some(want)));
    let only = || {
        let all: Vec<_> = instances.clone().collect();
        (all.len() == 1).then(|| all[0])
    };
    let Some((m, inst)) = by_id.or_else(by_model).or_else(|| if id.is_none() && model.is_none() { only() } else { None }) else { return };
    r.model = m.get("key").and_then(Value::as_str).map(str::to_string);
    if let Some(c) = inst.get("config") {
        read_lmstudio_config(c, r);
    }
    if let Some(vis) = m.pointer("/capabilities/vision").and_then(Value::as_bool) {
        r.vision = Some(vis);
    }
    add_source(r, "/api/v1/models");
}

/// A `config` or `load_config` object from LM Studio's REST API.
pub fn read_lmstudio_config(c: &Value, r: &mut Reported) {
    r.context_total = c.get("context_length").and_then(Value::as_u64).or(r.context_total);
    r.batch = u32_of(c.get("eval_batch_size")).or(r.batch);
    r.slots = u32_of(c.get("parallel")).or(r.slots);
    r.flash_attention = c.get("flash_attention").and_then(Value::as_bool).or(r.flash_attention);
    r.experts = u32_of(c.get("num_experts")).or(r.experts);
    r.kv_offload = c.get("offload_kv_cache_to_gpu").and_then(Value::as_bool).or(r.kv_offload);
}

/// LM Studio `GET /api/v0/models`: `loaded_context_length` of `model` (older versions).
pub fn read_lmstudio_v0(v: &Value, model: &str, r: &mut Reported) {
    let Some(m) = v.get("data").and_then(Value::as_array).and_then(|l| l.iter().find(|m| m.get("id").and_then(Value::as_str) == Some(model))) else { return };
    if let Some(c) = m.get("loaded_context_length").and_then(Value::as_u64) {
        r.context_total = Some(c);
        r.model = Some(model.to_string());
        add_source(r, "/api/v0/models");
    }
}

/// What Anvil estimated the setup needs, for the memory row.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Estimate {
    pub total_bytes: u64,
}

/// MiB (what llama.cpp's load log prints) as GiB, the unit Anvil shows memory in.
fn gb(mib: f64) -> String {
    format!("{:.1} GiB", mib / 1024.0)
}

fn num<T: std::fmt::Display>(v: Option<T>) -> Option<String> {
    v.map(|n| n.to_string())
}

fn on_off(v: Option<bool>) -> Option<String> {
    v.map(|b| if b { "on".into() } else { "off".into() })
}

/// The full comparison for one engine. `profile` is the profile Anvil started it with (`None`
/// for an engine started elsewhere: only what it reports is listed). `estimate` is Anvil's own
/// memory estimate for the setup, when it has one.
pub fn compare(engine: EngineKind, profile: Option<&Profile>, r: &Reported, estimate: Option<&Estimate>) -> Vec<AppliedRow> {
    let mut rows = Vec::new();
    let name = engine.display_name();
    let row = |setting: &str, asked: Option<String>, actual: Option<String>, status: AppliedStatus, note: Option<String>| AppliedRow {
        setting: setting.into(),
        asked,
        actual,
        status,
        note,
    };
    // A row for a value the profile may leave Auto (`asked` None means Auto).
    let auto_row = |setting: &str, asked: Option<String>, actual: Option<String>, auto_note: &str| -> AppliedRow {
        match (profile, asked, actual) {
            (None, _, actual) => {
                let status = if actual.is_some() { AppliedStatus::Applied } else { AppliedStatus::Unknown };
                row(setting, None, actual, status, None)
            }
            (Some(_), None, Some(actual)) => row(setting, Some("Auto".into()), Some(actual), AppliedStatus::Applied, Some(auto_note.to_string()).filter(|n| !n.is_empty())),
            (Some(_), None, None) => row(setting, Some("Auto".into()), None, AppliedStatus::Unknown, None),
            (Some(_), Some(asked), None) => row(setting, Some(asked), None, AppliedStatus::Unknown, Some(format!("{name} does not report it"))),
            (Some(_), Some(asked), Some(actual)) if asked.eq_ignore_ascii_case(&actual) => row(setting, Some(asked), Some(actual), AppliedStatus::Applied, None),
            (Some(_), Some(asked), Some(actual)) => {
                let note = format!("Asked for {asked}; {name} reports {actual}");
                row(setting, Some(asked), Some(actual), AppliedStatus::Differs, Some(note))
            }
        }
    };
    let llama_like = matches!(engine, EngineKind::LlamaCpp | EngineKind::Llamafile);

    // Context.
    match engine {
        EngineKind::LmStudio => {
            let asked = profile.and_then(|p| p.total_context()).map(|c| c.to_string());
            rows.push(auto_row("Context", asked, num(r.context_total.or(r.context_per_slot)), "LM Studio chose it"));
        }
        EngineKind::Ollama => {
            let asked = profile.and_then(|p| p.context).map(|c| c.to_string());
            rows.push(auto_row("Context per request", asked, num(r.context_per_slot), "Ollama's default for this GPU's memory"));
        }
        EngineKind::KoboldCpp => {
            let asked = profile.and_then(|p| p.total_context()).map(|c| c.clamp(256, 524_288).to_string());
            rows.push(auto_row("Context", asked, num(r.context_per_slot.or(r.context_total)), "KoboldCpp's default"));
        }
        _ => {
            let asked = profile.and_then(|p| p.context).map(|c| c.to_string());
            let auto_note = match (llama_like, r.fit_context, r.fit_unchanged) {
                (false, _, _) => String::new(),
                (true, Some((from, _)), _) => format!("--fit cut it from {from}, the model's maximum, to fit the free memory"),
                (true, None, true) => "the model's own maximum: it fit, so --fit changed nothing".to_string(),
                (true, None, false) => "--fit sized it to the free memory (the model's own context, shrunk when it does not fit)".to_string(),
            };
            let auto_note = auto_note.as_str();
            let per_slot = r.context_per_slot.or_else(|| match (r.context_total, r.slots, r.kv_unified) {
                (Some(t), _, Some(true)) => Some(t),
                (Some(t), Some(s), _) if s > 0 => Some(t / s as u64),
                _ => None,
            });
            let mut rw = auto_row("Context per slot", asked, num(per_slot), auto_note);
            // The quick-launch size Anvil chose (`profiles::cap_quick_launch_context`), not one the user typed.
            let capped = engine == EngineKind::LlamaCpp
                && profile.is_some_and(|p| crate::profiles::is_quick_launch(&p.name) && p.context == Some(crate::library::fit::QUICK_LAUNCH_CONTEXT));
            if capped && rw.status == AppliedStatus::Applied {
                rw.note = Some("Anvil starts a quick launch at 32K when the model allows more and that fits in GPU memory".into());
            }
            if r.kv_unified == Some(true) && rw.actual.is_some() {
                let shared = "the slots share one cache, so one request can use all of it";
                rw.note = Some(match rw.note.take() {
                    Some(n) => format!("{n} ({shared})"),
                    None => format!("The {}", shared.trim_start_matches("the ")),
                });
            }
            rows.push(rw);
        }
    }

    // Slots.
    if engine != EngineKind::Ollama || r.slots.is_some() {
        let asked = profile.and_then(|p| p.parallel).map(|n| n.to_string());
        let auto_note = match engine {
            _ if llama_like => "llama.cpp's automatic slots",
            EngineKind::LmStudio => "LM Studio chose it",
            _ => "",
        };
        let asked = match (engine, asked) {
            // KoboldCpp and MLX-LM get no flag for one slot.
            (EngineKind::KoboldCpp, None) => None,
            (_, a) => a,
        };
        if engine != EngineKind::MlxLm {
            rows.push(auto_row("Parallel slots", asked, num(r.slots), auto_note));
        }
    }

    // GPU offload.
    let asked_gpu = profile.map(|p| p.gpu_layers.clone());
    match engine {
        EngineKind::Ollama => {
            let actual = r.gpu_share.map(gpu_share_text);
            let rw = match asked_gpu {
                None => row("GPU offload", None, actual.clone(), if actual.is_some() { AppliedStatus::Applied } else { AppliedStatus::Unknown }, None),
                Some(GpuLayers::Auto) => row("GPU offload", Some("Auto".into()), actual, AppliedStatus::Applied, Some("Ollama splits the model between GPU and RAM itself".into())),
                Some(GpuLayers::Max) => match r.gpu_share {
                    Some(s) if s >= 0.995 => row("GPU offload", Some("Max".into()), actual, AppliedStatus::Applied, None),
                    Some(_) => row("GPU offload", Some("Max".into()), actual.clone(), AppliedStatus::Differs, Some(format!("Ollama decides the split itself and put {}", actual.unwrap_or_default()))),
                    None => row("GPU offload", Some("Max".into()), None, AppliedStatus::Unknown, None),
                },
                Some(other) => row("GPU offload", Some(gpu_text(&other)), actual, AppliedStatus::NotApplied, Some("Ollama takes num_gpu per model, in a Modelfile".into())),
            };
            rows.push(rw);
        }
        _ if r.gpu_layers.is_some() || llama_like => {
            let actual = r.gpu_layers.map(|(a, b)| if a >= b { format!("all {b} layers") } else { format!("{a} of {b} layers") });
            let rw = match (asked_gpu, r.gpu_layers) {
                (None, _) => row("GPU layers", None, actual.clone(), if actual.is_some() { AppliedStatus::Applied } else { AppliedStatus::Unknown }, None),
                (Some(GpuLayers::Auto), Some(_)) => row("GPU layers", Some("Auto".into()), actual, AppliedStatus::Applied, Some(format!("{name} placed them to fit the free memory"))),
                (Some(asked), None) => {
                    let why = if r.log_read {
                        "Not in the console: this llama.cpp build prints it only at log level 4 (-lv 4)"
                    } else {
                        "Not in the log: Anvil reads it only for engines it started"
                    };
                    row("GPU layers", Some(gpu_text(&asked)), None, AppliedStatus::Unknown, Some(why.into()))
                }
                (Some(asked), Some((a, b))) => {
                    let ok = match asked {
                        GpuLayers::Auto => true,
                        GpuLayers::Max => a >= b,
                        GpuLayers::Off => a == 0,
                        GpuLayers::Count(n) => a == n.min(b),
                    };
                    let note = (!ok).then(|| format!("Asked for {}; {a} of {b} layers went to the GPU", gpu_text(&asked)));
                    row("GPU layers", Some(gpu_text(&asked)), actual, if ok { AppliedStatus::Applied } else { AppliedStatus::Differs }, note)
                }
            };
            rows.push(rw);
        }
        // LM Studio does not report the offload it applied: say so when the profile asked for one.
        EngineKind::LmStudio => {
            if let Some(asked) = asked_gpu.filter(|g| *g != GpuLayers::Auto) {
                rows.push(row("GPU offload", Some(gpu_text(&asked)), None, AppliedStatus::Unknown, Some("LM Studio does not report the GPU offload it applied".into())));
            }
        }
        _ => {}
    }

    // Flash attention.
    if llama_like || engine == EngineKind::LmStudio || r.flash_attention.is_some() {
        let asked = profile.and_then(|p| p.flash_attention).map(|b| if b { "on".to_string() } else { "off".to_string() });
        rows.push(auto_row("Flash attention", asked, on_off(r.flash_attention), &format!("{name} chose it")));
    }

    // KV cache types.
    if r.kv_k.is_some() || profile.is_some_and(|p| p.kv_cache.is_some() || p.kv_cache_v.is_some()) {
        let asked = profile.and_then(|p| {
            let k = p.kv_cache.clone();
            let v = p.kv_v().map(str::to_string);
            match (k, v) {
                (None, None) => None,
                (k, v) if k == v => k,
                (k, v) => Some(format!("K {}, V {}", k.unwrap_or_else(|| "f16".into()), v.unwrap_or_else(|| "f16".into()))),
            }
        });
        let actual = match (&r.kv_k, &r.kv_v) {
            (Some(k), Some(v)) if k == v => Some(k.clone()),
            (Some(k), Some(v)) => Some(format!("K {k}, V {v}")),
            (Some(k), None) => Some(k.clone()),
            _ => None,
        };
        let not_taken = matches!(engine, EngineKind::LmStudio) && profile.is_some_and(|p| p.kv_cache.is_some());
        if not_taken {
            rows.push(row("KV cache", asked, actual, AppliedStatus::NotApplied, Some("Set it in LM Studio's model load settings".into())));
        } else {
            // Auto is f16; anything else came from raw arguments, extra flags or the engine's own
            // settings, not from this field.
            let auto_note = if actual.as_deref().is_none_or(|a| a == "f16") { "f16, the default" } else { "set outside the profile's KV cache field (raw arguments, extra flags or the engine's own settings)" };
            rows.push(auto_row("KV cache", asked, actual, auto_note));
        }
    }

    // Batch sizes and threads, when either side has them.
    let pairs: [(&str, Option<u32>, Option<u32>); 4] = [
        ("Batch", profile.and_then(|p| p.batch), r.batch),
        ("Physical batch", profile.and_then(|p| p.ubatch), r.ubatch),
        ("Threads", profile.and_then(|p| p.threads), r.threads),
        ("Batch threads", profile.and_then(|p| p.threads_batch), r.threads_batch),
    ];
    for (setting, asked, actual) in pairs {
        if asked.is_some() || (actual.is_some() && (setting == "Batch" || setting == "Physical batch")) {
            if profile.is_some() && asked.is_none() && actual.is_some() {
                rows.push(row(setting, Some("Auto".into()), num(actual), AppliedStatus::Applied, Some("the engine's default".into())));
            } else {
                rows.push(auto_row(setting, num(asked), num(actual), ""));
            }
        }
    }

    // Experts (LM Studio reports them).
    if r.experts.is_some() || profile.is_some_and(|p| p.experts.is_some()) {
        rows.push(auto_row("Experts per token", profile.and_then(|p| p.experts).map(|n| n.to_string()), num(r.experts), "the model's own"));
    }

    // Speculative decoding.
    if let Some(p) = profile.filter(|p| p.draft().is_some()) {
        let asked = p.draft().map(crate::engines::effective::file_name);
        let status = match r.speculative {
            Some(true) => AppliedStatus::Applied,
            Some(false) => AppliedStatus::Differs,
            None => AppliedStatus::Unknown,
        };
        let note = (r.speculative == Some(false)).then(|| format!("{name} reports no drafting; check the draft model in the console"));
        rows.push(row("Draft model", asked, r.speculative.map(|s| if s { "drafting".into() } else { "not drafting".into() }), status, note));
    } else if profile.is_none() && r.speculative == Some(true) {
        rows.push(row("Draft model", None, Some("drafting".into()), AppliedStatus::Applied, None));
    }

    // Vision projector.
    if let Some(p) = profile {
        match (p.mmproj_choice(), r.vision) {
            (Mmproj::File(f), Some(v)) => {
                let status = if v { AppliedStatus::Applied } else { AppliedStatus::Differs };
                rows.push(row("Vision", Some(file_name(f)), Some(if v { "on" } else { "off" }.into()), status, None));
            }
            (Mmproj::Off, Some(true)) => rows.push(row("Vision", Some("off".into()), Some("on".into()), AppliedStatus::Differs, Some("A projector is loaded anyway".into()))),
            (Mmproj::Auto, Some(v)) if llama_like => rows.push(row(
                "Vision",
                Some("Auto".into()),
                Some(if v { "on" } else { "off" }.into()),
                AppliedStatus::Applied,
                Some(if v { "a matching mmproj file was found beside the model" } else { "no matching mmproj file beside the model" }.into()),
            )),
            _ => {}
        }
    } else if let Some(v) = r.vision {
        rows.push(row("Vision", None, Some(if v { "on" } else { "off" }.into()), AppliedStatus::Applied, None));
    }

    // Server-side samplers (llama.cpp's defaults for requests that send none).
    if let Some(p) = profile.filter(|_| llama_like) {
        let samplers: [(&str, Option<f64>, Option<f64>); 5] = [
            ("Temperature", p.temperature, r.temperature),
            ("top_k", p.top_k.map(f64::from), r.top_k.map(f64::from)),
            ("top_p", p.top_p, r.top_p),
            ("min_p", p.min_p, r.min_p),
            ("Repeat penalty", p.repeat_penalty, r.repeat_penalty),
        ];
        for (setting, asked, actual) in samplers {
            if let Some(a) = asked {
                let close = actual.map(|x| (x - a).abs() < 1e-3);
                let status = match close {
                    Some(true) => AppliedStatus::Applied,
                    Some(false) => AppliedStatus::Differs,
                    None => AppliedStatus::Unknown,
                };
                let note = (close == Some(false)).then(|| format!("The server's default is {}; Anvil also sends {a} with each request", trim_float(actual.unwrap_or_default())));
                rows.push(row(setting, Some(trim_float(a)), actual.map(trim_float), status, note));
            }
        }
    }

    // Memory: what the engine allocated, next to Anvil's estimate. Memory is not a setting the
    // profile asks for, so the row never says "Differs"; when the estimate is far off, the note
    // says where the gap is.
    if let Some(m) = &r.memory {
        let total = m.gpu_total();
        let parts = format!("model {}, KV cache {}, compute {}", gb(m.model_gpu), gb(m.kv_gpu + m.state_gpu), gb(m.compute_gpu));
        let host = if m.model_host >= 1024.0 { format!("; {} of the model in system memory", gb(m.model_host)) } else { String::new() };
        match estimate {
            Some(e) if e.total_bytes > 0 => {
                let est_mib = e.total_bytes as f64 / 1024.0 / 1024.0;
                let mut note = format!("Anvil estimated {}, the engine allocated {} on the GPU ({parts}){host}", gb(est_mib), gb(total));
                // The estimate covers the whole model, also the part llama.cpp keeps in system memory.
                let gap = total + m.model_host - est_mib;
                if gap.abs() > 0.15 * est_mib.max(1.0) {
                    let allowance = crate::library::fit::OVERHEAD_BYTES as f64 / 1024.0 / 1024.0;
                    if (gap - (m.compute_gpu - allowance)).abs() <= gap.abs() / 2.0 {
                        note.push_str(&format!(
                            ". The gap is mostly compute buffers: the estimate allows {} for them, and llama.cpp took {} for this model and context",
                            gb(allowance),
                            gb(m.compute_gpu)
                        ));
                    } else {
                        note.push_str(". The estimate counts the weights, the KV cache and a flat allowance for working memory, so take it as a rough guide");
                    }
                }
                rows.push(row("GPU memory", Some(format!("about {}", gb(est_mib))), Some(gb(total)), AppliedStatus::Applied, Some(note)));
            }
            _ => rows.push(row("GPU memory", None, Some(gb(total)), AppliedStatus::Applied, Some(format!("{parts}{host}")))),
        }
    }

    rows
}

fn gpu_text(g: &GpuLayers) -> String {
    match g {
        GpuLayers::Auto => "Auto".into(),
        GpuLayers::Max => "Max".into(),
        GpuLayers::Off => "off".into(),
        GpuLayers::Count(n) => format!("{n} layers"),
    }
}

fn trim_float(v: f64) -> String {
    let s = format!("{v:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The whole "Applied" answer for one engine.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Applied {
    pub engine: Option<EngineKind>,
    /// The profile that started it; `None` for an engine started elsewhere.
    pub profile: Option<String>,
    pub rows: Vec<AppliedRow>,
    /// Profile fields this engine cannot take from Anvil, with where to set them.
    pub not_applied: Vec<String>,
    /// What was read (`/props`, `load log`, ...); empty when the engine said nothing.
    pub sources: Vec<String>,
    /// The differences in one or two plain sentences, when there are any.
    pub summary: Option<String>,
}

/// Build the answer: rows, the fields the engine cannot take, and a summary of the differences.
pub fn applied(engine: EngineKind, profile: Option<&Profile>, r: &Reported, estimate: Option<&Estimate>) -> Applied {
    let rows = compare(engine, profile, r, estimate);
    let mut not_applied = Vec::new();
    if let Some(p) = profile {
        not_applied.extend(launch::server_not_applied(p));
        if launch::uses_launch_args(engine) {
            if let Ok(a) = launch::launch_args(engine, p, if p.model.trim().is_empty() { "model" } else { &p.model }) {
                not_applied.extend(a.not_applied);
            }
        }
    }
    let differs: Vec<String> = rows.iter().filter(|r| r.status == AppliedStatus::Differs).map(differs_text).collect();
    let summary = match differs.len() {
        0 => None,
        1 => Some(format!("{}.", differs[0])),
        n => Some(format!("{n} settings differ from the profile. {}.", differs.join(". "))),
    };
    Applied { engine: Some(engine), profile: profile.map(|p| p.name.clone()), rows, not_applied, sources: r.sources.clone(), summary }
}

// ─── LM Studio: Reload with this profile (REST v1) ───

/// Fields neither a REST load nor `lms load` sets, each with `reason` and, where LM Studio has
/// one, the load setting to use instead.
fn lmstudio_unsettable(p: &Profile, reason: &str) -> Vec<String> {
    let settings = "; set it in LM Studio's model load settings";
    let mut out = Vec::new();
    match p.cpu_moe {
        Some(CpuMoe::All) => out.push(format!("MoE on CPU all ({reason}{settings})")),
        Some(CpuMoe::Layers(n)) => out.push(format!("MoE on CPU {n} layers ({reason}{settings})")),
        None => {}
    }
    for (label, v, where_) in [
        ("ubatch", p.ubatch, ""),
        ("threads", p.threads, settings),
        ("batch threads", p.threads_batch, ""),
        ("fit target", p.fit_target, ""),
        ("main GPU", p.main_gpu, settings),
    ] {
        if let Some(v) = v {
            out.push(format!("{label} {v} ({reason}{where_})"));
        }
    }
    if p.mlock {
        out.push(format!("lock in RAM ({reason}{settings})"));
    }
    if p.no_mmap {
        out.push(format!("no memory map ({reason}{settings})"));
    }
    if let Some(d) = p.draft() {
        out.push(format!("draft model {} ({reason}{settings})", file_name(d)));
    }
    if let Some(ts) = &p.tensor_split {
        out.push(format!("tensor split {ts} ({reason})"));
    }
    out
}

/// The body of `POST /api/v1/models/load` for a profile, and the fields the REST API cannot
/// set. Sent: `model`, `context_length` (context times slots, unless Auto), `eval_batch_size`
/// (the profile's batch), `flash_attention`, `num_experts`, and `echo_load_config: true` so
/// LM Studio answers with the configuration it applied. A REST load has no identifier: LM
/// Studio names the instance after the model key (`key:2` for a second copy), and Anvil keeps
/// that name for Stop.
pub fn lmstudio_load_body(p: &Profile) -> (Value, Vec<String>) {
    let mut body = json!({ "model": p.model.trim(), "echo_load_config": true });
    if let Some(c) = p.total_context() {
        body["context_length"] = json!(c);
    }
    if let Some(b) = p.batch {
        body["eval_batch_size"] = json!(b);
    }
    if let Some(fa) = p.flash_attention {
        body["flash_attention"] = json!(fa);
    }
    if let Some(n) = p.experts {
        body["num_experts"] = json!(n);
    }
    let mut skipped = Vec::new();
    let rest = "the REST API has no setting for it";
    let settings = "set it in LM Studio's model load settings";
    let gpu = match p.gpu_layers {
        GpuLayers::Auto => None,
        GpuLayers::Max => Some("max".to_string()),
        GpuLayers::Off => Some("off".to_string()),
        GpuLayers::Count(n) => Some(n.to_string()),
    };
    if let Some(g) = gpu {
        skipped.push(format!("gpu_layers {g} ({rest}; LM Studio decides the GPU offload)"));
    }
    if let Some(n) = p.parallel {
        skipped.push(format!("parallel {n} ({rest}; LM Studio keeps its own number of parallel predictions)"));
    }
    if let Some(kv) = &p.kv_cache {
        skipped.push(format!("kv_cache {kv} ({settings})"));
    }
    skipped.extend(lmstudio_unsettable(p, rest));
    (body, skipped)
}

/// The instances to unload before a reload: those whose id is the profile's name (an
/// identifier `lms load` gave it) and every loaded instance of the profile's model key.
pub fn lmstudio_instances_to_unload(models: &Value, p: &Profile) -> Vec<String> {
    let mut out = Vec::new();
    let Some(list) = models.get("models").and_then(Value::as_array) else { return out };
    for m in list {
        let key = m.get("key").and_then(Value::as_str).unwrap_or("");
        for inst in m.get("loaded_instances").and_then(Value::as_array).into_iter().flatten() {
            let Some(id) = inst.get("id").and_then(Value::as_str) else { continue };
            if (id == p.name || key == p.model.trim() || id == p.model.trim()) && !out.iter().any(|x| x == id) {
                out.push(id.to_string());
            }
        }
    }
    out
}

/// The body of `POST /api/v1/models/unload`.
pub fn lmstudio_unload_body(instance_id: &str) -> Value {
    json!({ "instance_id": instance_id })
}

/// LM Studio's answer to a load.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct LmStudioLoad {
    pub instance_id: String,
    pub load_time_seconds: Option<f64>,
    /// The configuration LM Studio applied (`load_config`), as rows against the profile.
    pub rows: Vec<AppliedRow>,
    /// Profile fields the REST API could not set.
    pub not_applied: Vec<String>,
}

/// Parse the answer to `POST /api/v1/models/load` and compare the echoed `load_config` with the
/// profile. `None` when the answer has no `instance_id`.
pub fn parse_lmstudio_load(v: &Value, p: &Profile) -> Option<LmStudioLoad> {
    let instance_id = v.get("instance_id").and_then(Value::as_str)?.to_string();
    let mut r = Reported::default();
    if let Some(c) = v.get("load_config") {
        read_lmstudio_config(c, &mut r);
        r.sources.push("load_config".into());
    }
    let mut rows = Vec::new();
    let mut push = |setting: &str, asked: Option<String>, actual: Option<String>| {
        let status = match (&asked, &actual) {
            (_, None) => AppliedStatus::Unknown,
            (None, Some(_)) => AppliedStatus::Applied,
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(b) => AppliedStatus::Applied,
            _ => AppliedStatus::Differs,
        };
        let note = match (&asked, &actual, status) {
            (Some(a), Some(b), AppliedStatus::Differs) => Some(format!("Asked for {a}; LM Studio applied {b}")),
            (None, Some(_), _) => Some("LM Studio chose it".to_string()),
            _ => None,
        };
        rows.push(AppliedRow { setting: setting.into(), asked: Some(asked.unwrap_or_else(|| "Auto".into())), actual, status, note });
    };
    push("Context", p.total_context().map(|c| c.to_string()), num(r.context_total));
    push("Parallel slots", p.parallel.map(|n| n.to_string()), num(r.slots));
    push("Eval batch size", p.batch.map(|b| b.to_string()), num(r.batch));
    push("Flash attention", on_off(p.flash_attention), on_off(r.flash_attention));
    if p.experts.is_some() || r.experts.is_some() {
        push("Experts per token", num(p.experts), num(r.experts));
    }
    if let Some(o) = r.kv_offload {
        rows.push(AppliedRow { setting: "KV cache on the GPU".into(), asked: Some("Auto".into()), actual: on_off(Some(o)), status: AppliedStatus::Applied, note: Some("LM Studio chose it".into()) });
    }
    Some(LmStudioLoad { instance_id, load_time_seconds: v.get("load_time_seconds").and_then(Value::as_f64), rows, not_applied: lmstudio_load_body(p).1 })
}

// ─── LM Studio: how Anvil loads a model ───
//
// LM Studio's REST API v1 exists since LM Studio 0.4.0. Read on 2026-12-05 and again on
// 2026-12-06:
// - https://lmstudio.ai/docs/developer/rest (v1 since 0.4.0; API tokens sent as `Authorization:
//   Bearer`)
// - https://lmstudio.ai/docs/developer/rest/load (`POST /api/v1/models/load`: `model`,
//   `context_length`, `eval_batch_size`, `flash_attention`, `num_experts`,
//   `offload_kv_cache_to_gpu`, `echo_load_config`; the answer has `instance_id`,
//   `load_time_seconds`, `status` and, when echoed, `load_config`. No field for parallel
//   predictions, the GPU offload, an identifier or a TTL.) A real echo (Mac, 2026-12-06) also
//   names `parallel`, `physical_batch_size`, `context_checkpoints`, `lazy_mode`, the prompt
//   template and the speculative-decoding settings LM Studio chose.
// - https://lmstudio.ai/docs/developer/rest/unload (`POST /api/v1/models/unload`: `instance_id`)
// - https://lmstudio.ai/docs/developer/rest/list (`GET /api/v1/models`: `loaded_instances[]`
//   with `id` and `config`, `parallel` included)
// - https://lmstudio.ai/docs/cli/local-models/load (`lms load`: `--context-length`, `--gpu`
//   (0-1, off or max), `--identifier`, `--ttl`, `--estimate-only`)
// Older LM Studio answers an unknown endpoint with "Unexpected endpoint or method", sometimes
// with status 200, which is why the answer is checked for that text too.

/// Whether a start loads `p` through LM Studio's REST API rather than `lms load`. The REST
/// load sets the context, eval batch size, flash attention and experts, and answers with what
/// LM Studio applied; only `lms load` sets parallel predictions and the GPU offload, and only it
/// takes raw arguments. So `lms load` is used when the profile has raw arguments, or sets slots
/// or GPU max/off and none of the fields only REST sets; REST otherwise (Auto profiles, quick
/// loads, and profiles that set batch, flash attention or experts).
pub fn lmstudio_rest_load(p: &Profile) -> bool {
    if !p.args.is_empty() {
        return false;
    }
    let cli_only = p.parallel.is_some() || matches!(p.gpu_layers, GpuLayers::Max | GpuLayers::Off);
    let rest_only = p.batch.is_some() || p.flash_attention.is_some() || p.experts.is_some();
    !cli_only || rest_only
}

/// How a load is sent to LM Studio.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "via", rename_all = "snake_case")]
pub enum LmStudioLoadVia {
    /// `POST /api/v1/models/load` with `body`; `lms` with `fallback` when the server has no such
    /// endpoint (LM Studio before 0.4) or refuses Anvil's token.
    Rest { body: Value, fallback: Vec<String> },
    /// `lms` with `args`: the profile asks for something only `lms load` sets (`reason`).
    Cli { args: Vec<String>, reason: String },
}

/// The load for `p`, with `cli_args` (the `lms` arguments, `load` first) as the `lms load`
/// form. See [`lmstudio_rest_load`].
pub fn lmstudio_load_via(p: &Profile, cli_args: Vec<String>) -> LmStudioLoadVia {
    if lmstudio_rest_load(p) {
        return LmStudioLoadVia::Rest { body: lmstudio_load_body(p).0, fallback: cli_args };
    }
    let mut needs = Vec::new();
    if !p.args.is_empty() {
        needs.push("raw arguments".to_string());
    }
    if let Some(n) = p.parallel {
        needs.push(format!("{n} parallel {}", if n == 1 { "slot" } else { "slots" }));
    }
    match p.gpu_layers {
        GpuLayers::Max => needs.push("GPU offload max".into()),
        GpuLayers::Off => needs.push("GPU offload off".into()),
        _ => {}
    }
    LmStudioLoadVia::Cli { args: cli_args, reason: format!("lms load, not the REST API: only lms load takes {}", needs.join(" and ")) }
}

/// What LM Studio cannot take from a start of `p` that loads through REST (`rest`) or
/// `lms load`, with where to set it instead.
pub fn lmstudio_not_applied(p: &Profile, rest: bool) -> Vec<String> {
    let mut out = Vec::new();
    if rest {
        out.extend(lmstudio_load_body(p).1);
    } else {
        let settings = "set it in LM Studio's model load settings";
        let no_flag = "lms load has no flag for it; LM Studio 0.4 and later take it through the REST API";
        if let GpuLayers::Count(n) = p.gpu_layers {
            out.push(format!("gpu_layers {n} (lms load takes max, off or a ratio; add --gpu 0.5 to the raw arguments)"));
        }
        if let Some(kv) = &p.kv_cache {
            out.push(format!("kv_cache {kv} ({settings})"));
        }
        if p.flash_attention.is_some() {
            out.push(format!("flash_attention ({no_flag})"));
        }
        if let Some(n) = p.experts {
            out.push(format!("experts {n} ({no_flag})"));
        }
        if let Some(n) = p.batch {
            out.push(format!("batch {n} ({no_flag}, as the eval batch size)"));
        }
        out.extend(lmstudio_unsettable(p, "lms load has no flag for it"));
    }
    if let Some(m) = p.min_p {
        out.push(format!("min_p {m} (LM Studio does not list it as a request field; set it in the model's settings in LM Studio)"));
    }
    out
}

/// What LM Studio's answer to `POST /api/v1/models/load` means.
#[derive(Clone, Debug, PartialEq)]
pub enum LmStudioAnswer {
    Loaded(LmStudioLoad),
    /// Use `lms load` instead, for the reason given (no such endpoint, or the token was refused).
    UseCli(String),
    /// The load failed; `lms load` would fail the same way.
    Failed(String),
}

/// The error in an LM Studio answer: `{"error": "..."}`, `{"error": {"message": "..."}}`, or the
/// start of the body.
pub fn lmstudio_error_text(body: &str) -> String {
    let v: Option<Value> = serde_json::from_str(body).ok();
    let from_json = v.as_ref().and_then(|v| v.get("error")).and_then(|e| e.as_str().map(str::to_string).or_else(|| e.get("message").and_then(Value::as_str).map(str::to_string)));
    let text = from_json.unwrap_or_else(|| body.trim().to_string());
    let short: String = text.chars().take(200).collect();
    if short.is_empty() { "no details".into() } else { short }
}

/// Read the answer to a REST load of `p`: HTTP `status` and the raw `body`.
pub fn lmstudio_load_answer(status: u16, body: &str, p: &Profile) -> LmStudioAnswer {
    if matches!(status, 404 | 405 | 501) || body.to_ascii_lowercase().contains("unexpected endpoint") {
        return LmStudioAnswer::UseCli("this LM Studio has no REST load (it came with LM Studio 0.4)".into());
    }
    if matches!(status, 401 | 403) {
        return LmStudioAnswer::UseCli("LM Studio's REST API asked for an API token Anvil does not have".into());
    }
    if !(200..300).contains(&status) {
        return LmStudioAnswer::Failed(format!("LM Studio answered {status}: {}", lmstudio_error_text(body)));
    }
    match serde_json::from_str::<Value>(body).ok().and_then(|v| parse_lmstudio_load(&v, p)) {
        Some(load) => LmStudioAnswer::Loaded(load),
        None => LmStudioAnswer::Failed(format!("LM Studio did not say it loaded the model: {}", lmstudio_error_text(body))),
    }
}

/// "Context: asked for 32768; LM Studio reports 4096" for a row that differs. The note's first
/// letter is lowered unless the note starts with a name ("Ollama decides ...", "Anvil ...").
fn differs_text(row: &AppliedRow) -> String {
    let detail = match &row.note {
        Some(n) => {
            let named = n.starts_with("Anvil") || EngineKind::ALL.iter().any(|k| n.starts_with(k.display_name()));
            let mut c = n.chars();
            match c.next() {
                Some(f) if !named => f.to_lowercase().chain(c).collect::<String>(),
                _ => n.clone(),
            }
        }
        None => format!("{} (the profile asks for {})", row.actual.clone().unwrap_or_default(), row.asked.clone().unwrap_or_default()),
    };
    format!("{}: {}", row.setting, detail.trim_end_matches('.'))
}

/// The settings of the instance LM Studio already has loaded for `p` (its identifier, or the
/// model key) that differ from the profile and that a reload with the profile would change,
/// in plain words. `None` when LM Studio lists no loaded instance of it.
pub fn lmstudio_differences(models: &Value, p: &Profile) -> Option<Vec<String>> {
    let mut r = Reported::default();
    read_lmstudio_v1(models, Some(p.name.as_str()), Some(p.model.trim()), &mut r);
    if r.sources.is_empty() {
        return None;
    }
    let rest = lmstudio_rest_load(p);
    let changes = |setting: &str| match setting {
        "Parallel slots" => !rest,
        "Flash attention" | "Batch" | "Experts per token" => rest,
        "KV cache" => false,
        _ => true,
    };
    Some(
        compare(EngineKind::LmStudio, Some(p), &r, None)
            .iter()
            .filter(|row| row.status == AppliedStatus::Differs && changes(&row.setting))
            .map(differs_text)
            .collect(),
    )
}

/// The thinking state a running profile asked for, for display ("off", "on", "engine default").
pub fn thinking_text(t: &Thinking) -> &'static str {
    match t {
        Thinking::Off => "off",
        Thinking::On => "on",
        Thinking::Default => "engine default",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/engines").join(name);
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn log() -> Vec<String> {
        include_str!("../../tests/fixtures/engines/llamacpp_load_log.txt").lines().map(str::to_string).collect()
    }

    fn llama_profile() -> Profile {
        Profile { name: "qwen-agents".into(), model: "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf".into(), context: Some(32768), parallel: Some(4), ..Profile::default() }
    }

    fn get<'a>(rows: &'a [AppliedRow], setting: &str) -> &'a AppliedRow {
        rows.iter().find(|r| r.setting == setting).unwrap_or_else(|| panic!("no row {setting}: {rows:#?}"))
    }

    #[test]
    fn llama_props_and_slots() {
        let mut r = Reported::default();
        read_llama_props(&fixture("llamacpp_props_current.json"), &mut r);
        assert_eq!((r.context_per_slot, r.slots), (Some(32768), Some(4)));
        assert_eq!(r.model.as_deref(), Some("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf"), "file name only");
        assert_eq!((r.vision, r.speculative), (Some(true), Some(true)));
        assert_eq!((r.temperature, r.top_k, r.top_p, r.min_p, r.repeat_penalty), (Some(0.6), Some(20), Some(0.95), Some(0.0), Some(1.0)));
        assert_eq!(r.sources, vec!["/props"]);
        // An older build's /props without params, then /slots.
        let mut old = Reported::default();
        read_llama_props(&fixture("llamacpp_props.json"), &mut old);
        assert_eq!((old.context_per_slot, old.slots, old.temperature), (Some(65536), Some(1), None));
        read_llama_slots(&fixture("llamacpp_slots.json"), &mut old);
        assert_eq!((old.slots, old.context_per_slot, old.speculative), (Some(4), Some(32768), Some(true)));
        assert_eq!(old.sources, vec!["/props", "/slots"]);
        // KoboldCpp answers /props the same way.
        let mut k = Reported::default();
        read_llama_props(&fixture("koboldcpp_props.json"), &mut k);
        assert_eq!((k.context_per_slot, k.slots), (Some(8192), Some(1)));
    }

    #[test]
    fn llama_load_log() {
        let mut r = Reported::default();
        read_llama_log(&log(), &mut r);
        assert_eq!(r.gpu_layers, Some((49, 49)));
        assert_eq!((r.context_total, r.context_per_slot, r.slots, r.kv_unified), (Some(131072), Some(32768), Some(4), Some(false)));
        assert_eq!((r.batch, r.ubatch), (Some(2048), Some(512)));
        assert_eq!(r.flash_attention, Some(true), "auto, resolved to enabled; the K/V rows probe is another switch");
        assert_eq!((r.kv_k.as_deref(), r.kv_v.as_deref()), (Some("q8_0"), Some("q8_0")));
        assert_eq!(r.vision, Some(true));
        let m = r.memory.clone().unwrap();
        assert!((m.model_gpu - 20124.69).abs() < 0.01 && (m.model_host - 515.31).abs() < 0.01);
        assert!((m.kv_gpu - 3264.0).abs() < 0.01 && (m.state_gpu - 251.25).abs() < 0.01 && (m.compute_gpu - 502.0).abs() < 0.01, "{m:?}");
        assert_eq!(r.sources, vec!["load log"]);
        // Flash attention that could not be used.
        let mut off = Reported::default();
        read_llama_log(&["llama_context: flash_attn = auto".into(), "llama_context: Flash Attention not supported, set to disabled".into()], &mut off);
        assert_eq!(off.flash_attention, Some(false));
        let mut older = Reported::default();
        read_llama_log(&["llama_context: Flash Attention was auto, set to enabled".into()], &mut older);
        assert_eq!(older.flash_attention, Some(true));
        let mut nothing = Reported::default();
        read_llama_log(&["[anvil] starting".into(), "random".into()], &mut nothing);
        assert_eq!(nothing, Reported { log_read: true, ..Reported::default() }, "a console was read, and it said nothing");
    }

    #[test]
    fn current_llama_cpp_logs() {
        let lines = |s: &str| s.lines().map(str::to_string).collect::<Vec<_>>();
        // b12359 at -lv 4 (how Anvil starts it), captured on an M4 Mac on 2026-12-06: the load
        // details, and what --fit changed.
        let mut r = Reported::default();
        read_llama_log(&lines(include_str!("../../tests/fixtures/engines/llamacpp_load_log_b12359_lv4.txt")), &mut r);
        assert_eq!(r.gpu_layers, Some((33, 33)));
        assert_eq!((r.context_total, r.context_per_slot, r.slots, r.kv_unified), (Some(231168), Some(231168), Some(4), Some(true)));
        assert_eq!(r.flash_attention, Some(true), "auto, resolved by resolve_fused_ops");
        assert_eq!((r.kv_k.as_deref(), r.kv_v.as_deref()), (Some("f16"), Some("f16")));
        assert_eq!((r.fit_context, r.fit_unchanged), (Some((262144, 231168)), false));
        let m = r.memory.clone().unwrap();
        assert!((m.model_gpu - 4861.28).abs() < 0.01 && (m.model_host - 545.62).abs() < 0.01, "{m:?}");
        assert!((m.kv_gpu - 7224.0).abs() < 0.01 && (m.state_gpu - 201.0).abs() < 0.01 && (m.compute_gpu - 4866.08).abs() < 0.01, "{m:?}");
        // llama.cpp's own table at exit said 17152 MiB on the GPU (model 4861, context 7425, compute 4866).
        assert!((m.gpu_total() - 17152.36).abs() < 0.01, "{}", m.gpu_total());
        // The same build at its default level keeps one line: slots and context, nothing else.
        let mut d = Reported::default();
        read_llama_log(&lines(include_str!("../../tests/fixtures/engines/llamacpp_load_log_b12359_default.txt")), &mut d);
        assert_eq!((d.slots, d.context_per_slot, d.kv_unified), (Some(4), Some(231168), Some(true)));
        assert_eq!((d.gpu_layers, d.flash_attention, d.kv_k.clone(), d.memory.clone()), (None, None, None, None));
        assert!(d.log_read && d.sources == vec!["load log"]);
        // The rows for a quick launch, read at each level.
        let quick = crate::profiles::quick_profile(EngineKind::LlamaCpp, Some("Qwen3.5-9B-Q4_K_M.gguf".into()), Some(9932), None, None);
        let a = applied(EngineKind::LlamaCpp, Some(&quick), &r, None);
        assert_eq!(
            get(&a.rows, "Context per slot").note.as_deref(),
            Some("--fit cut it from 262144, the model's maximum, to fit the free memory (the slots share one cache, so one request can use all of it)")
        );
        assert_eq!(get(&a.rows, "GPU layers").actual.as_deref(), Some("all 33 layers"));
        assert_eq!(get(&a.rows, "Flash attention").actual.as_deref(), Some("on"));
        assert_eq!(get(&a.rows, "GPU memory").actual.as_deref(), Some("16.8 GiB"));
        let max = Profile { gpu_layers: GpuLayers::Max, ..quick.clone() };
        let b = applied(EngineKind::LlamaCpp, Some(&max), &d, None);
        assert_eq!(get(&b.rows, "GPU layers").note.as_deref(), Some("Not in the console: this llama.cpp build prints it only at log level 4 (-lv 4)"));
        assert_eq!(get(&b.rows, "Parallel slots").actual.as_deref(), Some("4"));
        // A small model that fit whole: --fit changed nothing.
        let mut whole = Reported::default();
        read_llama_log(
            &lines("0.0 I srv    load_model: loading model 'q.gguf'\ncommon_params_fit_impl: will leave 16122 >= 1024 MiB of free device memory, no changes needed\nllama_context: n_ctx_seq             = 32768\n"),
            &mut whole,
        );
        assert!(whole.fit_unchanged && whole.fit_context.is_none());
        let w = applied(EngineKind::LlamaCpp, Some(&quick), &whole, None);
        assert_eq!(get(&w.rows, "Context per slot").note.as_deref(), Some("the model's own maximum: it fit, so --fit changed nothing"));
    }

    /// The Mac re-check (2026-12-06, llama.cpp b12359): Anvil's estimate next to what the engine
    /// allocated, for the three launches it made.
    #[test]
    fn the_memory_row_never_calls_an_estimate_gap_a_difference() {
        let quick = crate::profiles::quick_profile(EngineKind::LlamaCpp, Some("Qwen3.5-9B-Q4_K_M.gguf".into()), Some(9931), None, None);
        let gib = |g: f64| Estimate { total_bytes: (g * 1024.0 * 1024.0 * 1024.0) as u64 };
        let with = |model_gpu: f64, model_host: f64, kv_gpu: f64, state_gpu: f64, compute_gpu: f64| Reported {
            memory: Some(Allocation { model_gpu, model_host, kv_gpu, state_gpu, compute_gpu }),
            ..Reported::default()
        };
        // Qwen3.5-9B at 231168 tokens (a saved profile on Auto): 13.5 GiB estimated, 16.8 GiB taken.
        let long = applied(EngineKind::LlamaCpp, Some(&quick), &with(4861.28, 545.62, 7224.0, 201.0, 4866.08), Some(&gib(13.5)));
        let mem = get(&long.rows, "GPU memory");
        assert_eq!((mem.asked.as_deref(), mem.actual.as_deref(), mem.status), (Some("about 13.5 GiB"), Some("16.8 GiB"), AppliedStatus::Applied));
        assert!(
            mem.note.as_deref().unwrap().ends_with(". The gap is mostly compute buffers: the estimate allows 1.0 GiB for them, and llama.cpp took 4.8 GiB for this model and context"),
            "{:?}",
            mem.note
        );
        assert_eq!(long.summary, None, "an estimate gap is not a setting that differs");
        // Qwen2.5-1.5B at 32768: 2.9 GiB estimated, 2.0 GiB taken; the compute buffer is 0.2 GiB.
        let small = applied(EngineKind::LlamaCpp, Some(&quick), &with(934.0, 0.0, 896.0, 0.0, 210.0), Some(&gib(2.9)));
        assert!(get(&small.rows, "GPU memory").note.as_deref().unwrap().contains("llama.cpp took 0.2 GiB"));
        // Qwen3.5-9B at 32768: 7.5 GiB estimated, 6.7 GiB on the GPU plus 0.5 GiB in system memory: no gap to explain.
        let capped = applied(EngineKind::LlamaCpp, Some(&quick), &with(4861.28, 545.62, 1024.0, 201.0, 794.11), Some(&gib(7.5)));
        assert_eq!(
            get(&capped.rows, "GPU memory").note.as_deref(),
            Some("Anvil estimated 7.5 GiB, the engine allocated 6.7 GiB on the GPU (model 4.7 GiB, KV cache 1.2 GiB, compute 0.8 GiB)")
        );
        // A gap compute buffers do not explain gets the plain caveat.
        let odd = applied(EngineKind::LlamaCpp, Some(&quick), &with(2000.0, 0.0, 1000.0, 0.0, 1024.0), Some(&gib(10.0)));
        assert!(get(&odd.rows, "GPU memory").note.as_deref().unwrap().ends_with("so take it as a rough guide"));
    }

    #[test]
    fn the_context_row_says_when_anvil_chose_32k() {
        let r = Reported { context_per_slot: Some(32768), slots: Some(4), kv_unified: Some(true), ..Reported::default() };
        let mut quick = crate::profiles::quick_profile(EngineKind::LlamaCpp, Some("m.gguf".into()), Some(9931), None, None);
        quick.context = Some(crate::library::fit::QUICK_LAUNCH_CONTEXT);
        let a = applied(EngineKind::LlamaCpp, Some(&quick), &r, None);
        let ctx = get(&a.rows, "Context per slot");
        assert_eq!((ctx.asked.as_deref(), ctx.actual.as_deref(), ctx.status), (Some("32768"), Some("32768"), AppliedStatus::Applied));
        assert_eq!(
            ctx.note.as_deref(),
            Some("Anvil starts a quick launch at 32K when the model allows more and that fits in GPU memory (the slots share one cache, so one request can use all of it)")
        );
        // The same 32768 typed into a saved profile is the user's own.
        let saved = Profile { name: "coder".into(), ..quick.clone() };
        let s = applied(EngineKind::LlamaCpp, Some(&saved), &r, None);
        assert_eq!(get(&s.rows, "Context per slot").note.as_deref(), Some("The slots share one cache, so one request can use all of it"));
        // LM Studio picks the slots itself when the profile leaves them Auto.
        let lms = crate::profiles::quick_profile(EngineKind::LmStudio, Some("qwen3.5-9b".into()), None, None, None);
        let l = applied(EngineKind::LmStudio, Some(&lms), &Reported { slots: Some(4), context_total: Some(8192), ..Reported::default() }, None);
        assert_eq!(get(&l.rows, "Parallel slots").note.as_deref(), Some("LM Studio chose it"));
    }

    #[test]
    fn llama_comparison_rows() {
        let mut r = Reported::default();
        read_llama_props(&fixture("llamacpp_props_current.json"), &mut r);
        read_llama_log(&log(), &mut r);
        let mut p = llama_profile();
        p.kv_cache = Some("q8_0".into());
        p.temperature = Some(0.2);
        let a = applied(EngineKind::LlamaCpp, Some(&p), &r, Some(&Estimate { total_bytes: 25_000_000_000 }));
        let rows = &a.rows;
        assert_eq!(get(rows, "Context per slot").status, AppliedStatus::Applied);
        assert_eq!(get(rows, "Parallel slots").actual.as_deref(), Some("4"));
        let gpu = get(rows, "GPU layers");
        assert_eq!((gpu.asked.as_deref(), gpu.actual.as_deref(), gpu.status), (Some("Auto"), Some("all 49 layers"), AppliedStatus::Applied));
        assert_eq!(get(rows, "Flash attention").asked.as_deref(), Some("Auto"));
        assert_eq!(get(rows, "KV cache").status, AppliedStatus::Applied);
        let t = get(rows, "Temperature");
        assert_eq!((t.status, t.actual.as_deref()), (AppliedStatus::Differs, Some("0.6")));
        let mem = get(rows, "GPU memory");
        assert_eq!(mem.asked.as_deref(), Some("about 23.3 GiB"));
        assert_eq!(mem.actual.as_deref(), Some("23.6 GiB"));
        assert_eq!(mem.status, AppliedStatus::Applied);
        assert!(mem.note.as_deref().unwrap().starts_with("Anvil estimated 23.3 GiB, the engine allocated 23.6 GiB on the GPU (model 19.7 GiB"), "{:?}", mem.note);
        assert_eq!(a.summary.as_deref(), Some("Temperature: the server's default is 0.6; Anvil also sends 0.2 with each request."));
        assert_eq!(a.sources, vec!["/props", "load log"]);
    }

    #[test]
    fn differences_in_plain_words() {
        let mut r = Reported::default();
        read_llama_log(&log(), &mut r);
        let mut p = llama_profile();
        p.context = Some(65536);
        p.gpu_layers = GpuLayers::Count(60);
        p.flash_attention = Some(false);
        let a = applied(EngineKind::LlamaCpp, Some(&p), &r, None);
        assert_eq!(get(&a.rows, "Context per slot").note.as_deref(), Some("Asked for 65536; llama.cpp reports 32768"));
        assert_eq!(get(&a.rows, "GPU layers").status, AppliedStatus::Applied, "60 asked, the model has 49: all of them is what was asked");
        assert_eq!(get(&a.rows, "Flash attention").note.as_deref(), Some("Asked for off; llama.cpp reports on"));
        assert_eq!(
            a.summary.as_deref(),
            Some("2 settings differ from the profile. Context per slot: asked for 65536; llama.cpp reports 32768. Flash attention: asked for off; llama.cpp reports on."),
            "each difference names its setting"
        );
        p.gpu_layers = GpuLayers::Off;
        let a = applied(EngineKind::LlamaCpp, Some(&p), &r, None);
        assert_eq!(get(&a.rows, "GPU layers").note.as_deref(), Some("Asked for off; 49 of 49 layers went to the GPU"));
    }

    #[test]
    fn an_engine_started_elsewhere_lists_what_it_reports() {
        let mut r = Reported::default();
        read_llama_props(&fixture("llamacpp_props_current.json"), &mut r);
        let a = applied(EngineKind::LlamaCpp, None, &r, None);
        assert!(a.rows.iter().all(|row| row.asked.is_none()));
        assert_eq!(get(&a.rows, "Context per slot").actual.as_deref(), Some("32768"));
        assert_eq!(get(&a.rows, "GPU layers").status, AppliedStatus::Unknown, "no log for an engine Anvil did not start");
        assert!(a.not_applied.is_empty() && a.summary.is_none() && a.profile.is_none());
    }

    #[test]
    fn ollama_ps_says_how_much_is_on_the_gpu() {
        let mut r = Reported::default();
        read_ollama_ps(&fixture("ollama_api_ps.json"), Some("qwen3:8b"), &mut r);
        assert_eq!(r.context_per_slot, Some(32768));
        assert_eq!(gpu_share_text(r.gpu_share.unwrap()), "62% on GPU, the rest in RAM");
        assert_eq!(gpu_share_text(1.0), "all on the GPU");
        assert_eq!(gpu_share_text(0.0), "all in RAM (CPU)");
        let p = Profile { name: "o".into(), engine: EngineKind::Ollama, model: "qwen3:8b".into(), context: Some(16384), ..Profile::default() };
        let a = applied(EngineKind::Ollama, Some(&p), &r, None);
        let ctx = get(&a.rows, "Context per request");
        assert_eq!((ctx.status, ctx.note.as_deref()), (AppliedStatus::Differs, Some("Asked for 16384; Ollama reports 32768")));
        let gpu = get(&a.rows, "GPU offload");
        assert_eq!((gpu.asked.as_deref(), gpu.actual.as_deref(), gpu.status), (Some("Auto"), Some("62% on GPU, the rest in RAM"), AppliedStatus::Applied));
        let mut max = p.clone();
        max.gpu_layers = GpuLayers::Max;
        let m = applied(EngineKind::Ollama, Some(&max), &r, None);
        assert_eq!(get(&m.rows, "GPU offload").status, AppliedStatus::Differs);
        // A note that starts with a name keeps its capital in the summary.
        assert!(m.summary.as_deref().unwrap().contains("GPU offload: Ollama decides the split itself"), "{:?}", m.summary);
        assert!(m.summary.as_deref().unwrap().contains("Context per request: asked for 16384"), "{:?}", m.summary);
        max.gpu_layers = GpuLayers::Count(20);
        assert_eq!(get(&applied(EngineKind::Ollama, Some(&max), &r, None).rows, "GPU offload").status, AppliedStatus::NotApplied);
        // The model can be named with or without :latest; an unknown one reads nothing.
        let mut none = Reported::default();
        read_ollama_ps(&fixture("ollama_api_ps.json"), Some("llama3"), &mut none);
        assert!(none.sources.is_empty());
    }

    #[test]
    fn lm_studio_loaded_instance() {
        let v = fixture("lmstudio_api_v1_models.json");
        let mut r = Reported::default();
        read_lmstudio_v1(&v, Some("qwen36-32k-lmstudio"), Some("qwen/qwen3.6-35b-a3b"), &mut r);
        assert_eq!((r.context_total, r.batch, r.slots, r.flash_attention, r.experts, r.kv_offload), (Some(131072), Some(512), Some(4), Some(true), Some(8), Some(true)));
        assert_eq!(r.model.as_deref(), Some("qwen/qwen3.6-35b-a3b"));
        let p = Profile {
            name: "qwen36-32k-lmstudio".into(),
            engine: EngineKind::LmStudio,
            model: "qwen/qwen3.6-35b-a3b".into(),
            context: Some(32768),
            parallel: Some(4),
            kv_cache: Some("q8_0".into()),
            ..Profile::default()
        };
        let a = applied(EngineKind::LmStudio, Some(&p), &r, None);
        assert_eq!(get(&a.rows, "Context").status, AppliedStatus::Applied, "32768 x 4 slots");
        assert_eq!(get(&a.rows, "Parallel slots").status, AppliedStatus::Applied);
        assert_eq!(get(&a.rows, "KV cache").status, AppliedStatus::NotApplied);
        assert!(a.not_applied.iter().any(|n| n.starts_with("kv_cache q8_0")));
        assert!(!a.rows.iter().any(|r| r.setting == "GPU offload"), "Auto: nothing to confirm");
        // LM Studio does not report its GPU offload: an offload the profile asked for stays unconfirmed.
        let max = Profile { gpu_layers: GpuLayers::Max, ..p.clone() };
        let gpu = applied(EngineKind::LmStudio, Some(&max), &r, None).rows.into_iter().find(|r| r.setting == "GPU offload").unwrap();
        assert_eq!((gpu.asked.as_deref(), gpu.actual.as_deref(), gpu.status), (Some("Max"), None, AppliedStatus::Unknown));
        // A model loaded under its own key, and an older LM Studio's v0 list.
        let mut g = Reported::default();
        read_lmstudio_v1(&v, None, Some("google/gemma-4-26b-a4b"), &mut g);
        assert_eq!((g.context_total, g.batch), (Some(4096), None));
        let mut old = Reported::default();
        read_lmstudio_v0(&serde_json::from_str(include_str!("../../tests/fixtures/lmstudio_api_v0_models.json")).unwrap(), "qwen3.6-35b-a3b", &mut old);
        assert_eq!(old.context_total, Some(32768));
    }

    #[test]
    fn lm_studio_reload_body_and_answer() {
        let mut p = Profile {
            name: "qwen-lms".into(),
            engine: EngineKind::LmStudio,
            model: "qwen/qwen3.6-35b-a3b".into(),
            context: Some(32768),
            parallel: Some(2),
            flash_attention: Some(true),
            batch: Some(1024),
            experts: Some(8),
            ..Profile::default()
        };
        let (body, skipped) = lmstudio_load_body(&p);
        assert_eq!(
            body,
            json!({"model": "qwen/qwen3.6-35b-a3b", "context_length": 65536, "eval_batch_size": 1024, "flash_attention": true, "num_experts": 8, "echo_load_config": true})
        );
        assert!(skipped[0].starts_with("parallel 2 (the REST API has no setting for it"), "{skipped:?}");
        assert_eq!(skipped.len(), 1, "the name is not a setting: LM Studio names a REST-loaded instance itself: {skipped:?}");
        let auto = Profile { name: "lmstudio-quick".into(), engine: EngineKind::LmStudio, model: "m".into(), ..Profile::default() };
        let (b, s) = lmstudio_load_body(&auto);
        assert_eq!(b, json!({"model": "m", "echo_load_config": true}), "Auto sends nothing: LM Studio decides");
        assert!(s.is_empty(), "{s:?}");

        let out = parse_lmstudio_load(&fixture("lmstudio_v1_load_response.json"), &p).unwrap();
        assert_eq!(out.instance_id, "qwen/qwen3.6-35b-a3b");
        assert_eq!(out.load_time_seconds, Some(9.21));
        assert!(out.rows.iter().filter(|r| r.setting != "Parallel slots").all(|r| r.status == AppliedStatus::Applied), "{:#?}", out.rows);
        assert_eq!(get(&out.rows, "KV cache on the GPU").asked.as_deref(), Some("Auto"));
        // This answer names no parallel predictions, so the slots asked for stay unconfirmed.
        assert_eq!(get(&out.rows, "Parallel slots").status, AppliedStatus::Unknown);
        p.batch = Some(512);
        let out = parse_lmstudio_load(&fixture("lmstudio_v1_load_response.json"), &p).unwrap();
        assert_eq!(get(&out.rows, "Eval batch size").note.as_deref(), Some("Asked for 512; LM Studio applied 1024"));
        assert!(parse_lmstudio_load(&json!({"error": "x"}), &p).is_none());

        // A real answer (LM Studio on a Mac, 2026-12-06, template cut short): the echoed load
        // config also names the slots LM Studio chose, and fields Anvil does not show.
        let quick = Profile { name: "lmstudio-quick".into(), engine: EngineKind::LmStudio, model: "qwen3.5-9b".into(), context: None, parallel: None, ..Profile::default() };
        let real = parse_lmstudio_load(&fixture("lmstudio_v1_load_response_mac.json"), &quick).unwrap();
        assert_eq!((real.instance_id.as_str(), real.load_time_seconds), ("qwen3.5-9b", Some(1.472)));
        let shown: Vec<(&str, Option<&str>, Option<&str>)> = real.rows.iter().map(|r| (r.setting.as_str(), r.asked.as_deref(), r.actual.as_deref())).collect();
        assert_eq!(
            shown,
            vec![
                ("Context", Some("Auto"), Some("8192")),
                ("Parallel slots", Some("Auto"), Some("4")),
                ("Eval batch size", Some("Auto"), Some("2048")),
                ("Flash attention", Some("Auto"), Some("on")),
                ("KV cache on the GPU", Some("Auto"), Some("on")),
            ]
        );
        assert!(real.rows.iter().all(|r| r.status == AppliedStatus::Applied && r.note.as_deref() == Some("LM Studio chose it")), "{:#?}", real.rows);
    }

    #[test]
    fn lm_studio_loads_through_rest_unless_only_lms_load_can_do_it() {
        let quick = Profile { name: "lmstudio-quick".into(), engine: EngineKind::LmStudio, model: "qwen/qwen3.6-35b-a3b".into(), context: Some(8192), ..Profile::default() };
        assert!(lmstudio_rest_load(&quick), "a quick load (Auto slots and GPU) goes through REST");
        match lmstudio_load_via(&quick, vec!["load".into(), "qwen/qwen3.6-35b-a3b".into(), "-y".into()]) {
            LmStudioLoadVia::Rest { body, fallback } => {
                assert_eq!(body, json!({"model": "qwen/qwen3.6-35b-a3b", "context_length": 8192, "echo_load_config": true}));
                assert_eq!(fallback, vec!["load", "qwen/qwen3.6-35b-a3b", "-y"]);
            }
            other => panic!("{other:?}"),
        }
        // Slots or GPU max/off, and nothing only REST sets: lms load, which takes them.
        let mut slots = Profile { name: "agents-lms".into(), parallel: Some(4), gpu_layers: GpuLayers::Max, ..quick.clone() };
        assert!(!lmstudio_rest_load(&slots));
        match lmstudio_load_via(&slots, slots.lms_load_args()) {
            LmStudioLoadVia::Cli { args, reason } => {
                assert!(args.contains(&"--parallel".to_string()));
                assert_eq!(reason, "lms load, not the REST API: only lms load takes 4 parallel slots and GPU offload max");
            }
            other => panic!("{other:?}"),
        }
        // Flash attention only goes through REST: REST wins, and the slots are listed as not applied.
        slots.flash_attention = Some(true);
        assert!(lmstudio_rest_load(&slots));
        let n = lmstudio_not_applied(&slots, true);
        assert!(n[0].starts_with("gpu_layers max (the REST API has no setting for it") && n[1].starts_with("parallel 4"), "{n:?}");
        // Raw arguments are lms load flags.
        let mut raw = quick.clone();
        raw.args = vec!["--ttl".into(), "600".into()];
        raw.flash_attention = Some(true);
        assert!(!lmstudio_rest_load(&raw));
        assert!(matches!(lmstudio_load_via(&raw, vec![]), LmStudioLoadVia::Cli { reason, .. } if reason.ends_with("raw arguments")));
    }

    #[test]
    fn lm_studio_load_answers() {
        let p = Profile { name: "lmstudio-quick".into(), engine: EngineKind::LmStudio, model: "qwen/qwen3.6-35b-a3b".into(), context: Some(65536), ..Profile::default() };
        let ok = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/engines/lmstudio_v1_load_response.json")).unwrap();
        match lmstudio_load_answer(200, &ok, &p) {
            LmStudioAnswer::Loaded(l) => {
                assert_eq!(l.instance_id, "qwen/qwen3.6-35b-a3b");
                assert_eq!(get(&l.rows, "Context").status, AppliedStatus::Applied);
            }
            other => panic!("{other:?}"),
        }
        // LM Studio before 0.4: an unknown endpoint, sometimes answered with 200.
        assert!(matches!(lmstudio_load_answer(404, "Not Found", &p), LmStudioAnswer::UseCli(_)));
        let old = r#"{"error":"Unexpected endpoint or method. (POST /api/v1/models/load). Returning 200 anyway"}"#;
        assert!(matches!(lmstudio_load_answer(200, old, &p), LmStudioAnswer::UseCli(r) if r.contains("0.4")));
        assert!(matches!(lmstudio_load_answer(401, "", &p), LmStudioAnswer::UseCli(r) if r.contains("API token")));
        match lmstudio_load_answer(500, r#"{"error":{"message":"Failed to load model: not enough memory"}}"#, &p) {
            LmStudioAnswer::Failed(m) => assert_eq!(m, "LM Studio answered 500: Failed to load model: not enough memory"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(lmstudio_load_answer(200, r#"{"status":"loading"}"#, &p), LmStudioAnswer::Failed(m) if m.starts_with("LM Studio did not say it loaded the model")));
        assert_eq!(lmstudio_error_text(r#"{"error":"Model not found"}"#), "Model not found");
        assert_eq!(lmstudio_error_text("  "), "no details");
    }

    #[test]
    fn lm_studio_says_which_loaded_settings_differ() {
        let v = fixture("lmstudio_api_v1_models.json");
        // Gemma is loaded with LM Studio's 4096 context; the profile asks for 32768.
        let p = Profile { name: "gemma-lms".into(), engine: EngineKind::LmStudio, model: "google/gemma-4-26b-a4b".into(), context: Some(32768), ..Profile::default() };
        assert_eq!(lmstudio_differences(&v, &p), Some(vec!["Context: asked for 32768; LM Studio reports 4096".to_string()]));
        // Loaded under the profile's identifier with what it asks: nothing differs.
        let q = Profile {
            name: "qwen36-32k-lmstudio".into(),
            engine: EngineKind::LmStudio,
            model: "qwen/qwen3.6-35b-a3b".into(),
            context: Some(32768),
            parallel: Some(4),
            ..Profile::default()
        };
        assert_eq!(lmstudio_differences(&v, &q), Some(vec![]));
        // Slots a REST load cannot change are not offered as a reason to reload.
        let r = Profile { parallel: Some(2), flash_attention: Some(true), context: Some(65536), ..q.clone() };
        assert_eq!(lmstudio_differences(&v, &r), Some(vec![]), "{:?}", lmstudio_differences(&v, &r));
        let none = Profile { model: "qwen/qwen3-4b".into(), name: "x".into(), ..p.clone() };
        assert_eq!(lmstudio_differences(&v, &none), None, "not loaded at all");
    }

    #[test]
    fn lm_studio_instances_to_unload() {
        let v = fixture("lmstudio_api_v1_models.json");
        let p = Profile { name: "qwen36-32k-lmstudio".into(), engine: EngineKind::LmStudio, model: "qwen/qwen3.6-35b-a3b".into(), ..Profile::default() };
        assert_eq!(lmstudio_instances_to_unload(&v, &p), vec!["qwen36-32k-lmstudio"]);
        let g = Profile { name: "other".into(), engine: EngineKind::LmStudio, model: "google/gemma-4-26b-a4b".into(), ..Profile::default() };
        assert_eq!(lmstudio_instances_to_unload(&v, &g), vec!["google/gemma-4-26b-a4b"]);
        assert_eq!(lmstudio_unload_body("x"), json!({"instance_id": "x"}));
    }
}
