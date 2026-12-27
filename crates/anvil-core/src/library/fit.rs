//! "Will it fit?": weights + KV cache + recurrent state + overhead against VRAM and RAM.
//!
//! Two refinements over the naive formula:
//! - Hybrid attention (`attention_layout`): Qwen3-Next, Qwen3.5 and Qwen3.6 keep a KV cache in
//!   only every n-th layer (`<arch>.full_attention_interval`); Jamba, Nemotron-H, Granite 4 and
//!   LFM2 mark the layers without one by a zero in a per-layer `head_count_kv` array. The other
//!   layers hold a fixed-size recurrent state per sequence instead of a cache that grows with
//!   the context.
//! - Sliding-window attention (`window_layout`): Gemma 2/3/3n/4, gpt-oss, Cohere 2 and Llama 4
//!   keep only about `window * slots + ubatch` tokens in their window layers (llama.cpp's SWA
//!   cache, unless `--swa-full`), so only the global layers grow with the context.
//! - Unified memory (`memory_budget`): on Apple Silicon the GPU shares system RAM, and macOS
//!   lets it wire only about 75% of it by default, so counting all of RAM as VRAM overstates
//!   what fits.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::gguf::GgufInfo;
use crate::hardware::HardwareInfo;

pub const GIB: u64 = 1 << 30;

/// The flat allowance an estimate adds for compute buffers, the GPU runtime and similar when the
/// header does not give the model's width or vocabulary (see `overhead_bytes`).
pub const OVERHEAD_BYTES: u64 = GIB;

/// Tokens llama.cpp processes per step by default (`-ub 512`).
pub const DEFAULT_UBATCH: u64 = 512;

/// Compute buffers and runtime for a model at a context (total across slots). llama.cpp's real
/// compute buffers grow with the model and the context (about 0.2 GiB for a 1.5B model at 32K,
/// 4.8 GiB for Qwen3.5-9B at 231K on a Mac), so this is a rough rule fitted to those points:
/// 384 MiB of runtime, the logits buffer (`vocab * ubatch * 4` bytes) and 4 bytes per embedding
/// value per context token. Without the embedding length and vocabulary it is `OVERHEAD_BYTES`.
pub fn overhead_bytes(info: &GgufInfo, context: u64) -> u64 {
    if info.embedding_length.is_none() && info.vocab_size.is_none() {
        return OVERHEAD_BYTES;
    }
    let logits = info.vocab_size.unwrap_or(0).saturating_mul(DEFAULT_UBATCH * 4);
    let activations = context.saturating_mul(info.embedding_length.unwrap_or(0)).saturating_mul(4);
    (384u64 << 20).saturating_add(logits).saturating_add(activations)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FitInput {
    /// Size of the model file(s) on disk.
    pub weights_bytes: u64,
    pub block_count: u64,
    pub head_count_kv: u64,
    pub key_length: u64,
    pub value_length: u64,
    /// Total context tokens across all slots (per-slot context times parallel slots).
    pub context: u64,
    /// Bytes per KV element, see `kv_bytes_per_element`.
    pub kv_bytes_per_element: f64,
    pub vram_bytes: u64,
    pub ram_bytes: u64,
    /// Compute buffers, CUDA context and similar. Default 1 GiB.
    pub overhead_bytes: u64,
    /// Layers that keep a KV cache, when not all of them do (hybrid attention).
    #[serde(default)]
    pub kv_layers: Option<u64>,
    /// Sum of KV heads over the layers that keep a KV cache. When set it replaces
    /// `block_count * head_count_kv` in the KV formula.
    #[serde(default)]
    pub kv_head_layers: Option<u64>,
    /// Fixed recurrent state of all non-attention layers, for one sequence (f32).
    #[serde(default)]
    pub recurrent_state_bytes: u64,
    /// Parallel sequences (slots): the recurrent state is kept once per slot.
    #[serde(default = "one")]
    pub slots: u64,
    /// The GPU shares system memory (Apple Silicon); `vram_bytes` is then the GPU's share of it.
    #[serde(default)]
    pub unified_memory: bool,
    /// Sliding-window layers: the sum of `heads * (key_length + value_length)` over them. Their
    /// cache holds `min(context, swa_tokens)` tokens; `kv_head_layers` then counts only the
    /// global layers.
    #[serde(default)]
    pub swa_kv_elements_per_token: u64,
    /// Tokens a window layer keeps (`window * slots + ubatch`, padded to 256 like llama.cpp).
    #[serde(default)]
    pub swa_tokens: u64,
    /// Window layers and the window, for the note.
    #[serde(default)]
    pub swa_layers: u64,
    #[serde(default)]
    pub swa_window: u64,
}

fn one() -> u64 {
    1
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Everything fits in VRAM.
    FitsVram,
    /// Needs part of the model in system RAM: works, decode gets much slower.
    PartialOffload,
    /// More than VRAM plus 80% of RAM.
    DoesNotFit,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FitEstimate {
    pub kv_cache_bytes: u64,
    pub total_bytes: u64,
    pub verdict: Verdict,
    /// Share of the total that can sit in VRAM, 0.0..=1.0 (1.0 when it fits).
    pub gpu_fraction: f64,
    /// Recurrent state for all slots (hybrid and state-space models), included in the total.
    #[serde(default)]
    pub recurrent_state_bytes: u64,
    /// The GPU memory the verdict was measured against.
    #[serde(default)]
    pub vram_bytes: u64,
    /// Plain-language notes on how the estimate was made (hybrid attention, unified memory).
    #[serde(default)]
    pub notes: Vec<String>,
}

/// Which layers keep a KV cache, and how big the recurrent state of the others is.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AttentionLayout {
    pub total_layers: u64,
    /// Layers with a KV cache.
    pub kv_layers: u64,
    /// Sum of KV heads over `kv_layers`.
    pub kv_head_layers: u64,
    /// Layers with a fixed recurrent state instead (0 for ordinary transformers).
    pub recurrent_layers: u64,
    /// Recurrent state of all those layers for one sequence, in bytes (0 when unknown).
    pub recurrent_state_bytes: u64,
    /// `uniform`, `full_attention_interval` or `per_layer_heads`.
    pub source: String,
}

/// The attention layout from a GGUF header. Returns `None` without `block_count`, or without any
/// KV head count.
///
/// - A per-layer `head_count_kv` array: layers with a non-zero entry keep a KV cache; the sum of
///   the entries replaces `block_count * head_count_kv`.
/// - `full_attention_interval = n` (n > 1): layer `i` (0-based) uses full attention when
///   `(i + 1) % n == 0`, which is llama.cpp's rule for Qwen3-Next and Qwen3.5/3.6.
/// - Otherwise every layer keeps a KV cache.
///
/// Recurrent state per layer and sequence, in f32 as llama.cpp keeps it:
/// conv `(conv_kernel - 1) * (inner_size + 2 * group_count * state_size)` plus
/// ssm `state_size * inner_size` elements.
pub fn attention_layout(info: &GgufInfo) -> Option<AttentionLayout> {
    let total = info.block_count?;
    let (kv_layers, kv_head_layers, source) = match (&info.head_count_kv_per_layer, info.full_attention_interval) {
        (Some(per_layer), _) if !per_layer.is_empty() => {
            let layers: Vec<u64> = per_layer.iter().copied().take(total as usize).collect();
            let kv = layers.iter().filter(|h| **h > 0).count() as u64;
            (kv, layers.iter().sum(), "per_layer_heads")
        }
        (_, Some(n)) if n > 1 => {
            let heads = info.head_count_kv?;
            let kv = (0..total).filter(|i| (i + 1) % n == 0).count() as u64;
            (kv, kv * heads, "full_attention_interval")
        }
        _ => {
            let heads = info.head_count_kv?;
            (total, total * heads, "uniform")
        }
    };
    let recurrent_layers = total.saturating_sub(kv_layers);
    let per_layer_state = info.ssm.as_ref().map_or(0, |s| {
        let conv = s.conv_kernel.saturating_sub(1) * (s.inner_size + 2 * s.group_count * s.state_size);
        (conv + s.state_size * s.inner_size) * 4
    });
    Some(AttentionLayout {
        total_layers: total,
        kv_layers,
        kv_head_layers,
        recurrent_layers,
        recurrent_state_bytes: recurrent_layers * per_layer_state,
        source: source.into(),
    })
}

/// Sliding-window attention as llama.cpp applies it: the window and, per layer, whether it is a
/// window layer. `None` for models without one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WindowLayout {
    pub window: u64,
    pub swa: Vec<bool>,
    /// Layers from this index on reuse an earlier layer's cache (Gemma 3n and 4) and keep none.
    pub kv_from: u64,
}

/// llama.cpp's per-architecture rules (`src/models/<arch>.cpp`, checked 2026-12-15): the window
/// from `attention.sliding_window` (Gemma 2 defaults to 4096, Llama 4 to an 8192 chunk), the
/// pattern from `attention.sliding_window_pattern` (an array, or n: every n-th layer is global)
/// or the architecture's default (gemma2 2, gemma3 6, gemma3n 5, cohere2 4, gpt-oss 2, llama4 4;
/// gemma4 always stores the array). Gemma 3 without a window key, and Llama 4 with a zero one,
/// use full attention. Another architecture counts only when it states both keys.
pub fn window_layout(info: &GgufInfo) -> Option<WindowLayout> {
    let total = info.block_count?;
    let arch = info.architecture.as_deref().unwrap_or("");
    let default_pattern = match arch {
        "gemma2" | "gpt-oss" => Some(2),
        "gemma3" => info.sliding_window.filter(|w| *w > 0).map(|_| 6),
        "gemma3n" => Some(5),
        "cohere2" | "llama4" => Some(4),
        _ => None,
    };
    let window = match (arch, info.sliding_window) {
        ("llama4", Some(0)) => return None,
        (_, Some(w)) => w,
        ("gemma2", None) => 4096,
        ("llama4", None) => 8192,
        _ => return None,
    };
    if window == 0 {
        return None;
    }
    let swa: Vec<bool> = match (&info.sliding_window_layers, info.sliding_window_pattern.or(default_pattern)) {
        (Some(layers), _) if !layers.is_empty() => (0..total).map(|i| layers.get(i as usize).copied().unwrap_or(false)).collect(),
        (_, Some(n)) => (0..total).map(|i| n == 0 || i % n < n - 1).collect(),
        _ => return None,
    };
    let shared = match arch {
        "gemma3n" => total.saturating_sub(20),
        _ => info.shared_kv_layers.unwrap_or(0),
    };
    Some(WindowLayout { window, swa, kv_from: total.saturating_sub(shared) })
}

/// KV heads per layer (0: no KV cache), following the same rules as `attention_layout`.
fn heads_per_layer(info: &GgufInfo) -> Option<Vec<u64>> {
    let total = info.block_count?;
    match (&info.head_count_kv_per_layer, info.full_attention_interval) {
        (Some(per_layer), _) if !per_layer.is_empty() => Some((0..total).map(|i| per_layer.get(i as usize).copied().unwrap_or(0)).collect()),
        (_, Some(n)) if n > 1 => {
            let heads = info.head_count_kv?;
            Some((0..total).map(|i| if (i + 1) % n == 0 { heads } else { 0 }).collect())
        }
        _ => Some(vec![info.head_count_kv?; total as usize]),
    }
}

/// How much memory the GPU can use, and how much RAM is left for offloaded layers.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MemoryBudget {
    pub vram_bytes: u64,
    pub ram_bytes: u64,
    /// The GPU shares system RAM (Apple Silicon).
    pub unified: bool,
    /// Share of RAM counted as GPU memory when unified (1.0 for a discrete GPU).
    pub gpu_share: f64,
}

/// Rough share of unified memory macOS lets the GPU wire by default (see
/// `gpu_limit::estimated_default_mb`: two thirds up to 16 GB, three quarters above).
pub const UNIFIED_GPU_SHARE: f64 = 0.75;

/// The memory budget for fit estimates. With an Apple GPU (unified memory) the GPU gets the
/// macOS default limit that hardware detection already put in its `vram_total_mb`, or `share`
/// of RAM (clamped to 0.1..=1.0) when the user set one, and offloaded layers get the rest of
/// RAM; otherwise the largest GPU's VRAM and all of RAM (`HardwareInfo::fit_budget`).
pub fn memory_budget(hw: &HardwareInfo, share: Option<f64>) -> MemoryBudget {
    let (vram, ram) = hw.fit_budget();
    // Several cards of the main vendor already add up in `fit_budget` (llama.cpp's `-sm layer`).
    // Apple Silicon, and machines whose only GPU is integrated (AMD APUs, Intel iGPUs).
    if hw.unified_memory() {
        let vram = match share {
            Some(s) => (hw.ram_total_bytes as f64 * s.clamp(0.1, 1.0)) as u64,
            None => vram.min(hw.ram_total_bytes),
        };
        let gpu_share = if hw.ram_total_bytes > 0 { vram as f64 / hw.ram_total_bytes as f64 } else { 1.0 };
        return MemoryBudget { vram_bytes: vram, ram_bytes: hw.ram_total_bytes - vram, unified: true, gpu_share };
    }
    MemoryBudget { vram_bytes: vram, ram_bytes: ram, unified: false, gpu_share: 1.0 }
}

/// The discrete GPUs a model can be split across: those of the main vendor with at least 4 GiB.
/// Empty for unified memory (Apple). One card when only one qualifies.
pub fn counted_gpus(hw: &HardwareInfo) -> Vec<&crate::hardware::Gpu> {
    if hw.unified_memory() {
        return Vec::new();
    }
    let vendor = hw.primary_gpu_vendor();
    let cards: Vec<_> = hw.gpus.iter().filter(|g| g.vendor == vendor && g.vram_total_mb >= 4096).collect();
    if cards.len() > 1 {
        return cards;
    }
    hw.gpus.iter().max_by_key(|g| g.vram_total_mb).into_iter().collect()
}

/// Bytes per element for a llama.cpp KV cache type (case-insensitive):
/// f32 4; f16, fp16, bf16 2; q8_0 34/32; q5_1 24/32; q5_0 22/32; q4_1 20/32; q4_0 and iq4_nl 18/32.
/// Unknown types return `None`.
pub fn kv_bytes_per_element(cache_type: &str) -> Option<f64> {
    let lower = cache_type.to_lowercase();
    match lower.as_str() {
        "f32" => Some(4.0),
        "f16" | "fp16" | "bf16" => Some(2.0),
        "f8_e4m3" => Some(1.0),
        "q8_0" => Some(34.0 / 32.0),
        "q5_1" => Some(24.0 / 32.0),
        "q5_0" => Some(22.0 / 32.0),
        "q4_1" => Some(20.0 / 32.0),
        "q4_0" | "iq4_nl" => Some(18.0 / 32.0),
        _ => None,
    }
}

/// kv = context * block_count * head_count_kv * (key_length + value_length) * bytes_per_element,
/// rounded up to a whole byte (`kv_head_layers`, when set, replaces `block_count * head_count_kv`).
/// total = weights + kv + recurrent_state_bytes * slots + overhead.
/// Verdict: total <= vram -> FitsVram (gpu_fraction 1.0); total <= vram + 0.8 * ram ->
/// PartialOffload (gpu_fraction = vram / total); otherwise DoesNotFit (gpu_fraction = vram / total).
/// A zero total gives FitsVram with fraction 1.0.
pub fn estimate(input: &FitInput) -> FitEstimate {
    let head_layers = input.kv_head_layers.unwrap_or(input.block_count * input.head_count_kv);
    let swa_tokens = input.context.min(input.swa_tokens);
    let kv_cache_bytes_f64 = (input.context as f64 * head_layers as f64 * (input.key_length + input.value_length) as f64
        + swa_tokens as f64 * input.swa_kv_elements_per_token as f64)
        * input.kv_bytes_per_element;
    estimate_with_cache(input, kv_cache_bytes_f64.ceil() as u64)
}

fn estimate_with_cache(input: &FitInput, kv_cache_bytes: u64) -> FitEstimate {
    let recurrent_state_bytes = input.recurrent_state_bytes.saturating_mul(input.slots.max(1));

    let total_bytes = input
        .weights_bytes
        .saturating_add(kv_cache_bytes)
        .saturating_add(recurrent_state_bytes)
        .saturating_add(input.overhead_bytes);

    let mut notes = Vec::new();
    if let Some(kv_layers) = input.kv_layers.filter(|k| *k < input.block_count) {
        notes.push(format!(
            "Hybrid attention: only {kv_layers} of {} layers keep a KV cache; the others hold a fixed state of {} per slot.",
            input.block_count,
            size_text(input.recurrent_state_bytes)
        ));
    }
    if input.swa_layers > 0 {
        notes.push(format!(
            "Sliding window: {} of {} layers keep only the last {} tokens per slot, so their cache does not grow with the context.",
            input.swa_layers, input.block_count, input.swa_window
        ));
    }
    if input.unified_memory {
        notes.push(format!(
            "Unified memory: {} of RAM counted as GPU memory, the macOS GPU memory limit read from this Mac (about three quarters of RAM by default; raising iogpu.wired_limit_mb allows more, see the Hardware page).",
            size_text(input.vram_bytes)
        ));
    }
    let base = FitEstimate {
        kv_cache_bytes,
        total_bytes,
        verdict: Verdict::FitsVram,
        gpu_fraction: 1.0,
        recurrent_state_bytes,
        vram_bytes: input.vram_bytes,
        notes,
    };

    if total_bytes == 0 || total_bytes <= input.vram_bytes {
        return base;
    }
    let vram = input.vram_bytes as f64;
    let ram = input.ram_bytes as f64;
    let total_f64 = total_bytes as f64;
    let gpu_fraction = vram / total_f64;
    if total_f64 <= vram + 0.8 * ram {
        FitEstimate { verdict: Verdict::PartialOffload, gpu_fraction, ..base }
    } else {
        FitEstimate { verdict: Verdict::DoesNotFit, gpu_fraction, ..base }
    }
}

fn size_text(b: u64) -> String {
    let g = b as f64 / GIB as f64;
    if g >= 10.0 {
        format!("{g:.0} GiB")
    } else if g >= 0.1 {
        format!("{g:.1} GiB")
    } else {
        format!("{:.0} MiB", b as f64 / (1 << 20) as f64)
    }
}

/// Build a `FitInput` from a GGUF header for a discrete GPU and one slot; see `input_for_budget`.
pub fn input_from_gguf(
    info: &GgufInfo,
    weights_bytes: u64,
    context: u64,
    cache_type: &str,
    vram_bytes: u64,
    ram_bytes: u64,
) -> Option<FitInput> {
    let budget = MemoryBudget { vram_bytes, ram_bytes, unified: false, gpu_share: 1.0 };
    input_for_budget(info, weights_bytes, context, cache_type, &budget, 1)
}

/// Build a `FitInput` from a GGUF header. `key_length` and `value_length` default to
/// `embedding_length / head_count` when the header lacks them. Returns `None` when `block_count`,
/// `head_count_kv`, or both the explicit lengths and the embedding/head pair are missing, or when
/// `cache_type` is unknown. Overhead comes from `overhead_bytes`; sliding-window layers from
/// `window_layout`. The attention layout (`attention_layout`) sets the
/// KV layers and the recurrent state of hybrid models.
pub fn input_for_budget(
    info: &GgufInfo,
    weights_bytes: u64,
    context: u64,
    cache_type: &str,
    budget: &MemoryBudget,
    slots: u64,
) -> Option<FitInput> {
    let block_count = info.block_count?;
    let head_count_kv = info.head_count_kv?;
    let layout = attention_layout(info)?;

    let kv_bpe = kv_bytes_per_element(cache_type)?;

    let (key_length, value_length) = match (info.key_length, info.value_length) {
        (Some(k), Some(v)) => (k, v),
        _ => {
            let embedding_length = info.embedding_length?;
            let head_count = info.head_count?;
            let dim = embedding_length.checked_div(head_count)?;
            (dim, dim)
        }
    };
    let hybrid = layout.source != "uniform";
    let slots = slots.max(1);

    // Sliding-window models: only the global layers grow with the context.
    let mut kv_head_layers = hybrid.then_some(layout.kv_head_layers);
    let (mut swa_elems, mut swa_tokens, mut swa_layers, mut swa_window) = (0, 0, 0, 0);
    if let (Some(w), Some(heads)) = (window_layout(info), heads_per_layer(info)) {
        let k_swa = info.key_length_swa.unwrap_or(key_length);
        let v_swa = info.value_length_swa.unwrap_or(value_length);
        let mut global = 0;
        for (i, h) in heads.iter().enumerate() {
            if i as u64 >= w.kv_from || *h == 0 {
                continue;
            }
            if w.swa[i] {
                swa_layers += 1;
                swa_elems += h * (k_swa + v_swa);
            } else {
                global += h;
            }
        }
        kv_head_layers = Some(global);
        swa_window = w.window;
        swa_tokens = (w.window * slots + DEFAULT_UBATCH).div_ceil(256) * 256;
    }

    Some(FitInput {
        weights_bytes,
        block_count,
        head_count_kv,
        key_length,
        value_length,
        context,
        kv_bytes_per_element: kv_bpe,
        vram_bytes: budget.vram_bytes,
        ram_bytes: budget.ram_bytes,
        overhead_bytes: overhead_bytes(info, context),
        kv_layers: hybrid.then_some(layout.kv_layers),
        kv_head_layers,
        recurrent_state_bytes: layout.recurrent_state_bytes,
        slots,
        unified_memory: budget.unified,
        swa_kv_elements_per_token: swa_elems,
        swa_tokens,
        swa_layers,
        swa_window,
    })
}

/// Estimate a profile with complete GGUF weights and any projector the engine will load.
/// Auto context counts only fixed needs. Auto llama.cpp slots share one cache but each
/// holds its own recurrent state. Separate K and V formats apply to llama.cpp and llamafile.
pub fn profile_estimate(
    info: &GgufInfo,
    weights: (u64, u32),
    projector_bytes: u64,
    profile: &crate::profiles::Profile,
    budget: &MemoryBudget,
) -> Option<FitEstimate> {
    use crate::engines::EngineKind;
    let slots = profile.parallel.map(u64::from).unwrap_or(if profile.engine == EngineKind::LlamaCpp { LLAMA_AUTO_SLOTS } else { 1 });
    let k = profile.kv_cache.as_deref().unwrap_or("f16");
    let v = match profile.engine {
        EngineKind::LlamaCpp | EngineKind::Llamafile => profile.kv_v().unwrap_or(k),
        _ => k,
    };
    let total = weights.0.checked_add(projector_bytes)?;
    let input = input_for_budget(info, total, profile.total_context().unwrap_or(0), k, budget, slots)?;
    let mut out = if k.eq_ignore_ascii_case(v) {
        estimate(&input)
    } else {
        // A sliding-window layer can have different head dimensions from a global layer.
        let v_bytes = kv_bytes_per_element(v)?;
        let per_head = |key: u64, value: u64| key as f64 * input.kv_bytes_per_element + value as f64 * v_bytes;
        let heads = input.kv_head_layers.unwrap_or_else(|| input.block_count.saturating_mul(input.head_count_kv));
        let global = input.context as f64 * heads as f64 * per_head(input.key_length, input.value_length);
        let key = info.key_length_swa.unwrap_or(input.key_length);
        let value = info.value_length_swa.unwrap_or(input.value_length);
        let window_heads = input.swa_kv_elements_per_token.checked_div(key.checked_add(value)?).unwrap_or(0);
        let window = input.context.min(input.swa_tokens) as f64 * window_heads as f64 * per_head(key, value);
        estimate_with_cache(&input, (global + window).ceil() as u64)
    };
    if weights.1 > 1 {
        out.notes.push(format!("Model weights include all {} parts ({}).", weights.1, size_text(weights.0)));
    }
    if projector_bytes > 0 {
        out.notes.push(format!("Vision projector included ({}).", size_text(projector_bytes)));
    }
    if input.context > 0 {
        let unit = if slots == 1 { "slot" } else { "slots" };
        out.notes.push(format!("Cache for {} tokens across {slots} {unit}, K {k} and V {v}.", input.context));
    }
    if profile.draft().is_some() {
        out.notes.push("A separate draft model can require additional memory.".into());
    }
    Some(out)
}

/// Read the same resolved files the command preview uses. The caller resolves Auto
/// projectors once using Profile::with_auto_mmproj before building the command and fit.
pub fn profile_estimate_for(
    path: &Path,
    profile: &crate::profiles::Profile,
    budget: &MemoryBudget,
) -> Result<FitEstimate, &'static str> {
    use crate::profiles::{Mmproj, takes_mmproj};
    use super::scan::complete_model_bytes;
    let weights = complete_model_bytes(path).ok_or("Select a readable GGUF file. For a split model, select part one and keep all parts together.")?;
    let projector = match profile.mmproj_choice() {
        Mmproj::File(file) if takes_mmproj(profile.engine) => {
            complete_model_bytes(Path::new(file)).ok_or("Check the vision projector path. Its size is unavailable.")?.0
        }
        _ => 0,
    };
    let info = super::gguf::read_gguf_header(path).map_err(|_| "Could not read this GGUF header.")?;
    profile_estimate(&info, weights, projector, profile, budget).ok_or("The GGUF header or selected cache format does not provide enough information to estimate memory.")
}

/// The library's "will it fit" estimate for a GGUF at a context: llama-server's automatic slots
/// (`LLAMA_AUTO_SLOTS`), the GPUs llama.cpp would split it across (`counted_gpus`), and
/// `extra_bytes` for a vision projector loaded beside it. With `count_used_vram` (no engine of
/// Anvil's is holding memory now) the GPU memory other programs use is taken off the budget.
pub fn library_estimate(
    info: &GgufInfo,
    weights_bytes: u64,
    extra_bytes: u64,
    context: u64,
    cache_type: &str,
    hw: &HardwareInfo,
    share: Option<f64>,
    count_used_vram: bool,
) -> Option<FitEstimate> {
    let mut budget = memory_budget(hw, share);
    let gpus = counted_gpus(hw);
    let used: u64 = gpus.iter().filter_map(|g| g.vram_used_mb).sum::<u64>() * (1 << 20);
    let used = if count_used_vram && !budget.unified { used.min(budget.vram_bytes) } else { 0 };
    budget.vram_bytes -= used;
    let input = input_for_budget(info, weights_bytes.saturating_add(extra_bytes), context, cache_type, &budget, LLAMA_AUTO_SLOTS)?;
    let mut e = estimate(&input);
    if gpus.len() > 1 {
        e.notes.push(format!("Measured across {} GPUs: llama.cpp splits the layers between them.", gpus.len()));
    }
    if used >= 256 << 20 {
        e.notes.push(format!("{} of GPU memory is in use by other programs and is not counted.", size_text(used)));
    }
    if extra_bytes > 0 {
        e.notes.push(format!("Vision projector counted ({}).", size_text(extra_bytes)));
    }
    e.notes.push("An estimate: compute buffers are approximated from the model's width, vocabulary and context.".into());
    Some(e)
}

/// Context a llama.cpp quick launch starts with when it fits (L's 0.5.1 decision): room for
/// coding agents and long chats, without filling GPU memory with the model's full context.
pub const QUICK_LAUNCH_CONTEXT: u64 = 32_768;

/// Slots llama-server runs when `-np` is not given: 4 sequences sharing one cache.
pub const LLAMA_AUTO_SLOTS: u64 = 4;

/// The context for a llama.cpp quick launch: `QUICK_LAUNCH_CONTEXT` when the model allows more
/// and that context fits in GPU memory (the `FitsVram` verdict, f16 cache); `None` when the
/// model's own context is no larger or unknown, or 32K would not fit, so no flag is passed and
/// llama.cpp sizes it (`--fit`). With `parallel` unset the slots share one cache of the whole
/// context (llama.cpp's unified cache); with it set each slot gets the context.
pub fn quick_launch_context(info: &GgufInfo, weights_bytes: u64, budget: &MemoryBudget, parallel: Option<u32>) -> Option<u64> {
    if info.context_length? <= QUICK_LAUNCH_CONTEXT {
        return None;
    }
    let (cache_tokens, slots) = match parallel {
        Some(p) => (QUICK_LAUNCH_CONTEXT * u64::from(p.max(1)), u64::from(p.max(1))),
        None => (QUICK_LAUNCH_CONTEXT, LLAMA_AUTO_SLOTS),
    };
    let input = input_for_budget(info, weights_bytes, cache_tokens, "f16", budget, slots)?;
    (estimate(&input).verdict == Verdict::FitsVram).then_some(QUICK_LAUNCH_CONTEXT)
}

/// `quick_launch_context` for a GGUF file (a split model counts every part). `None` when the
/// file cannot be read.
pub fn quick_launch_context_for(path: &Path, budget: &MemoryBudget, parallel: Option<u32>) -> Option<u64> {
    let info = super::gguf::read_gguf_header(path).ok()?;
    let size = super::scan::model_bytes(path).ok()?;
    quick_launch_context(&info, size, budget, parallel)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::install::GpuVendor;

    fn base() -> FitInput {
        FitInput {
            weights_bytes: 20 * GIB,
            block_count: 48,
            head_count_kv: 4,
            key_length: 128,
            value_length: 128,
            context: 32768,
            kv_bytes_per_element: 2.0,
            vram_bytes: 32 * GIB,
            ram_bytes: 128 * GIB,
            overhead_bytes: GIB,
            kv_layers: None,
            kv_head_layers: None,
            recurrent_state_bytes: 0,
            slots: 1,
            unified_memory: false,
            swa_kv_elements_per_token: 0,
            swa_tokens: 0,
            swa_layers: 0,
            swa_window: 0,
        }
    }

    #[test]
    fn kv_types() {
        assert_eq!(kv_bytes_per_element("f16"), Some(2.0));
        assert_eq!(kv_bytes_per_element("BF16"), Some(2.0));
        assert_eq!(kv_bytes_per_element("f32"), Some(4.0));
        assert_eq!(kv_bytes_per_element("q8_0"), Some(34.0 / 32.0));
        assert_eq!(kv_bytes_per_element("q4_0"), Some(18.0 / 32.0));
        assert_eq!(kv_bytes_per_element("iq4_nl"), Some(18.0 / 32.0));
        assert_eq!(kv_bytes_per_element("q5_1"), Some(24.0 / 32.0));
        assert_eq!(kv_bytes_per_element("turbo"), None);
    }

    #[test]
    fn fits_in_vram() {
        let e = estimate(&base());
        // 32768 * 48 * 4 * 256 * 2 = 3 GiB
        assert_eq!(e.kv_cache_bytes, 3 * GIB);
        assert_eq!(e.total_bytes, 24 * GIB);
        assert_eq!(e.verdict, Verdict::FitsVram);
        assert_eq!(e.gpu_fraction, 1.0);
    }

    #[test]
    fn partial_and_too_big() {
        let mut i = base();
        i.vram_bytes = 12 * GIB;
        let e = estimate(&i);
        assert_eq!(e.verdict, Verdict::PartialOffload);
        assert!((e.gpu_fraction - 0.5).abs() < 1e-9);
        i.ram_bytes = 10 * GIB;
        let e = estimate(&i);
        assert_eq!(e.verdict, Verdict::DoesNotFit);
    }

    #[test]
    fn q8_cache_rounds_up() {
        let mut i = base();
        i.kv_bytes_per_element = 34.0 / 32.0;
        i.context = 3;
        i.block_count = 1;
        i.head_count_kv = 1;
        i.key_length = 1;
        i.value_length = 0;
        assert_eq!(estimate(&i).kv_cache_bytes, 4); // 3 * 1.0625 = 3.19 -> 4
    }

    #[test]
    fn from_gguf_header() {
        let info = GgufInfo {
            block_count: Some(48),
            head_count_kv: Some(4),
            embedding_length: Some(4096),
            head_count: Some(32),
            ..Default::default()
        };
        let i = input_from_gguf(&info, 20 * GIB, 8192, "q8_0", 32 * GIB, 64 * GIB).unwrap();
        assert_eq!(i.key_length, 128);
        assert_eq!(i.value_length, 128);
        // 384 MiB + 8192 tokens * 4096 * 4 bytes (no vocabulary in this header).
        assert_eq!(i.overhead_bytes, (384 << 20) + 8192 * 4096 * 4);
        assert_eq!(i.kv_bytes_per_element, 34.0 / 32.0);
        assert!(input_from_gguf(&info, 1, 1, "nope", 1, 1).is_none());
        let missing = GgufInfo { block_count: Some(1), ..Default::default() };
        assert!(input_from_gguf(&missing, 1, 1, "f16", 1, 1).is_none());
        let explicit = GgufInfo {
            block_count: Some(2),
            head_count_kv: Some(2),
            key_length: Some(64),
            value_length: Some(32),
            ..Default::default()
        };
        let i = input_from_gguf(&explicit, 1, 1, "f16", 1, 1).unwrap();
        assert_eq!((i.key_length, i.value_length), (64, 32));
    }

    #[test]
    fn old_fit_inputs_still_deserialize() {
        let json = r#"{"weights_bytes":1,"block_count":1,"head_count_kv":1,"key_length":1,"value_length":1,
            "context":1,"kv_bytes_per_element":2.0,"vram_bytes":1,"ram_bytes":1,"overhead_bytes":0}"#;
        let i: FitInput = serde_json::from_str(json).unwrap();
        assert_eq!((i.slots, i.kv_head_layers, i.unified_memory), (1, None, false));
    }

    /// Qwen3.6-35B-A3B as its GGUF header states it (read from the Q4_K_M file on the reference
    /// PC, 2026-11-30): 40 layers, full attention every 4th, 2 KV heads of 256+256.
    fn qwen36() -> GgufInfo {
        use crate::library::gguf::SsmShape;
        GgufInfo {
            architecture: Some("qwen35moe".into()),
            block_count: Some(40),
            head_count: Some(16),
            head_count_kv: Some(2),
            embedding_length: Some(2048),
            key_length: Some(256),
            value_length: Some(256),
            full_attention_interval: Some(4),
            ssm: Some(SsmShape { conv_kernel: 4, state_size: 128, inner_size: 4096, group_count: 16 }),
            ..Default::default()
        }
    }

    #[test]
    fn hybrid_interval_layout_matches_llama_cpp() {
        let l = attention_layout(&qwen36()).unwrap();
        assert_eq!(l.kv_layers, 10, "layers 3, 7, ..., 39");
        assert_eq!(l.kv_head_layers, 20);
        assert_eq!(l.recurrent_layers, 30);
        // per layer: conv 3 * (4096 + 2*16*128) = 24576, ssm 128*4096 = 524288 -> 548864 f32
        assert_eq!(l.recurrent_state_bytes, 30 * 548_864 * 4);
        assert_eq!(l.source, "full_attention_interval");
        // Qwen3.8-27B: 65 blocks (one MTP layer), interval 4 -> 16 attention layers.
        let mut q = qwen36();
        q.block_count = Some(65);
        assert_eq!(attention_layout(&q).unwrap().kv_layers, 16);
    }

    #[test]
    fn hybrid_kv_cache_is_a_quarter_of_the_naive_one() {
        let info = qwen36();
        let i = input_from_gguf(&info, 21 * GIB, 262_144, "f16", 32 * GIB, 128 * GIB).unwrap();
        let e = estimate(&i);
        // 262144 tokens * 10 layers * 2 heads * 512 * 2 bytes = 5 GiB (the naive formula says 20).
        assert_eq!(e.kv_cache_bytes, 5 * GIB);
        assert_eq!(e.recurrent_state_bytes, 30 * 548_864 * 4);
        assert_eq!(e.total_bytes, 21 * GIB + 5 * GIB + 30 * 548_864 * 4 + overhead_bytes(&info, 262_144));
        assert_eq!(e.verdict, Verdict::FitsVram);
        assert!(e.notes[0].contains("10 of 40 layers"), "{:?}", e.notes);
        let mut naive = i.clone();
        naive.kv_head_layers = None;
        assert_eq!(estimate(&naive).kv_cache_bytes, 20 * GIB);
    }

    #[test]
    fn recurrent_state_scales_with_slots() {
        let budget = MemoryBudget { vram_bytes: 32 * GIB, ram_bytes: 0, unified: false, gpu_share: 1.0 };
        let one = estimate(&input_for_budget(&qwen36(), GIB, 1024, "q8_0", &budget, 1).unwrap());
        let four = estimate(&input_for_budget(&qwen36(), GIB, 1024, "q8_0", &budget, 4).unwrap());
        assert_eq!(four.recurrent_state_bytes, 4 * one.recurrent_state_bytes);
        assert_eq!(four.kv_cache_bytes, one.kv_cache_bytes, "context is the total across slots");
    }

    #[test]
    fn per_layer_head_array_counts_only_attention_layers() {
        let info = GgufInfo {
            block_count: Some(8),
            head_count_kv: Some(8),
            head_count_kv_per_layer: Some(vec![0, 0, 0, 8, 0, 0, 0, 8]),
            key_length: Some(128),
            value_length: Some(128),
            ..Default::default()
        };
        let l = attention_layout(&info).unwrap();
        assert_eq!((l.kv_layers, l.kv_head_layers, l.recurrent_layers), (2, 16, 6));
        assert_eq!(l.recurrent_state_bytes, 0, "no ssm shape in the header");
        let i = input_from_gguf(&info, 0, 1000, "f16", GIB, GIB).unwrap();
        assert_eq!(estimate(&i).kv_cache_bytes, 1000 * 16 * 256 * 2);
    }

    #[test]
    fn plain_transformers_are_unchanged() {
        let info = GgufInfo {
            block_count: Some(48),
            head_count_kv: Some(4),
            key_length: Some(128),
            value_length: Some(128),
            ..Default::default()
        };
        let l = attention_layout(&info).unwrap();
        assert_eq!((l.kv_layers, l.recurrent_layers, l.source.as_str()), (48, 0, "uniform"));
        let i = input_from_gguf(&info, 20 * GIB, 32768, "f16", 32 * GIB, 128 * GIB).unwrap();
        assert_eq!(i.kv_layers, None);
        let e = estimate(&i);
        assert_eq!(e.kv_cache_bytes, 3 * GIB);
        assert!(e.notes.is_empty());
        assert!(attention_layout(&GgufInfo::default()).is_none());
    }

    fn mac(ram_gib: u64) -> HardwareInfo {
        HardwareInfo {
            os: "Darwin".into(),
            os_version: None,
            cpu_brand: "Apple M4 Max".into(),
            cpu_cores: 16,
            cpu_threads: 16,
            ram_total_bytes: ram_gib * GIB,
            ram_available_bytes: 0,
            gpus: vec![crate::hardware::Gpu {
                name: "Apple GPU (unified memory)".into(),
                vendor: GpuVendor::Apple,
                vram_total_mb: crate::hardware::apple_gpu_budget_mb(ram_gib * 1024),
                vram_used_mb: None,
                driver: None,
                utilization_pct: None,
                temperature_c: None,
                unified: false,
            }],
            disks: vec![],
        }
    }

    #[test]
    fn apple_silicon_counts_three_quarters_of_ram_as_gpu_memory() {
        let b = memory_budget(&mac(64), None);
        assert!(b.unified);
        assert_eq!(b.vram_bytes, 48 * GIB);
        assert_eq!(b.ram_bytes, 16 * GIB);
        assert_eq!(memory_budget(&mac(64), Some(0.9)).vram_bytes, (64.0 * 0.9 * GIB as f64) as u64);
        assert_eq!(memory_budget(&mac(64), Some(5.0)).vram_bytes, 64 * GIB, "clamped to all of RAM");
        assert_eq!(memory_budget(&mac(24), None).vram_bytes, 18 * GIB, "three quarters above 16 GB");
        assert_eq!(memory_budget(&mac(16), None).vram_bytes, 10922 * (1 << 20), "two thirds up to 16 GB");
        // A 50 GiB model on a 64 GiB Mac no longer "fits in VRAM".
        let info = GgufInfo {
            block_count: Some(1),
            head_count_kv: Some(1),
            key_length: Some(1),
            value_length: Some(1),
            ..Default::default()
        };
        let e = estimate(&input_for_budget(&info, 50 * GIB, 1, "f16", &b, 1).unwrap());
        assert_eq!(e.verdict, Verdict::PartialOffload);
        assert_eq!(e.vram_bytes, 48 * GIB);
        assert!(e.notes.iter().any(|n| n.contains("Unified memory")), "{:?}", e.notes);
    }

    fn gpu(vram_gib: u64) -> MemoryBudget {
        MemoryBudget { vram_bytes: vram_gib * GIB, ram_bytes: 64 * GIB, unified: false, gpu_share: 1.0 }
    }

    /// A plain transformer that allows 128K: 48 layers, 4 KV heads of 128+128.
    fn long_context_model() -> GgufInfo {
        GgufInfo {
            block_count: Some(48),
            head_count_kv: Some(4),
            key_length: Some(128),
            value_length: Some(128),
            context_length: Some(131_072),
            ..Default::default()
        }
    }

    #[test]
    fn profile_fit_counts_all_weights_explicit_slots_and_the_selected_projector() {
        let mut p = crate::profiles::Profile {
            engine: crate::engines::EngineKind::LlamaCpp,
            context: Some(16_384),
            parallel: Some(2),
            ..Default::default()
        };
        let model = long_context_model();
        let e = profile_estimate(&model, (20 * GIB, 3), GIB, &p, &gpu(24)).unwrap();
        assert_eq!(e.total_bytes, 25 * GIB);
        assert_eq!(e.verdict, Verdict::PartialOffload);
        assert!(e.notes.iter().any(|n| n.contains("3 parts")));
        assert!(e.notes.iter().any(|n| n.contains("projector")));
        p.context = None;
        let auto = profile_estimate(&model, (20 * GIB, 3), 0, &p, &gpu(24)).unwrap();
        assert_eq!(auto.kv_cache_bytes, 0);
        assert_eq!(auto.total_bytes, 21 * GIB);
    }

    #[test]
    fn a_profile_with_separate_k_and_v_precision_counts_asymmetric_heads_and_window_layers() {
        let mut p = crate::profiles::Profile {
            engine: crate::engines::EngineKind::LlamaCpp,
            context: Some(2048),
            parallel: Some(1),
            kv_cache: Some("q8_0".into()),
            kv_cache_v: Some("f16".into()),
            ..Default::default()
        };
        let model = GgufInfo {
            block_count: Some(2),
            head_count_kv: Some(1),
            key_length: Some(128),
            value_length: Some(64),
            key_length_swa: Some(32),
            value_length_swa: Some(96),
            sliding_window: Some(512),
            sliding_window_layers: Some(vec![false, true]),
            ..Default::default()
        };
        let check = |p: &crate::profiles::Profile| profile_estimate(&model, (GIB, 1), 0, p, &gpu(8));
        // Global K/V use 136 + 128 bytes per token, the window 34 + 192 for 512 + 512 tokens.
        assert_eq!(check(&p).unwrap().kv_cache_bytes, 2048 * 264 + 1024 * 226);
        p.kv_cache_v = Some("unsupported".into());
        assert!(check(&p).is_none());
        p.engine = crate::engines::EngineKind::Ollama;
        assert_eq!(check(&p).unwrap().kv_cache_bytes, 2048 * 204 + 1024 * 136);
    }

    #[test]
    fn quick_launches_start_at_32k_only_when_it_fits() {
        let m = long_context_model();
        // 20 GiB of weights + a 3 GiB f16 cache for 32K + 1 GiB overhead = 24 GiB.
        assert_eq!(quick_launch_context(&m, 20 * GIB, &gpu(24), None), Some(QUICK_LAUNCH_CONTEXT));
        assert_eq!(quick_launch_context(&m, 20 * GIB, &gpu(23), None), None, "32K does not fit: llama.cpp sizes it");
        // Two set slots get 32K each: a 6 GiB cache, 27 GiB in all.
        assert_eq!(quick_launch_context(&m, 20 * GIB, &gpu(26), Some(2)), None);
        assert_eq!(quick_launch_context(&m, 20 * GIB, &gpu(27), Some(2)), Some(QUICK_LAUNCH_CONTEXT));
        // A model that allows no more than 32K, or does not say, keeps llama.cpp's own sizing.
        let short = GgufInfo { context_length: Some(32_768), ..long_context_model() };
        assert_eq!(quick_launch_context(&short, GIB, &gpu(80), None), None);
        let unknown = GgufInfo { context_length: None, ..long_context_model() };
        assert_eq!(quick_launch_context(&unknown, GIB, &gpu(80), None), None);
        // Without the shape of its cache there is no estimate either.
        let shapeless = GgufInfo { head_count_kv: None, ..long_context_model() };
        assert_eq!(quick_launch_context(&shapeless, GIB, &gpu(80), None), None);
    }

    #[test]
    fn auto_slots_count_the_recurrent_state_four_times() {
        // Qwen3.6-35B-A3B allows 256K; its 30 recurrent layers hold about 63 MiB per slot.
        let q = GgufInfo { context_length: Some(262_144), ..qwen36() };
        let weights = 20 * GIB;
        let input = input_for_budget(&q, weights, QUICK_LAUNCH_CONTEXT, "f16", &gpu(64), LLAMA_AUTO_SLOTS).unwrap();
        let total = estimate(&input).total_bytes;
        let exact = MemoryBudget { vram_bytes: total, ..gpu(64) };
        assert_eq!(quick_launch_context(&q, weights, &exact, None), Some(QUICK_LAUNCH_CONTEXT));
        let short = MemoryBudget { vram_bytes: total - 1, ..gpu(64) };
        assert_eq!(quick_launch_context(&q, weights, &short, None), None);
    }

    #[test]
    fn quick_launch_context_reads_the_file() {
        // A GGUF header with no tensors: general.architecture, then the llama.* numbers.
        let mut v = b"GGUF".to_vec();
        v.extend(3u32.to_le_bytes());
        v.extend(0u64.to_le_bytes());
        let numbers = [("llama.context_length", 131_072u64), ("llama.block_count", 1), ("llama.attention.head_count_kv", 1), ("llama.attention.key_length", 128), ("llama.attention.value_length", 128)];
        v.extend((numbers.len() as u64 + 1).to_le_bytes());
        let text = |v: &mut Vec<u8>, s: &str| {
            v.extend((s.len() as u64).to_le_bytes());
            v.extend(s.as_bytes());
        };
        text(&mut v, "general.architecture");
        v.extend(8u32.to_le_bytes());
        text(&mut v, "llama");
        for (k, n) in numbers {
            text(&mut v, k);
            v.extend(10u32.to_le_bytes());
            v.extend(n.to_le_bytes());
        }
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("tiny.gguf");
        std::fs::write(&file, &v).unwrap();
        assert_eq!(quick_launch_context_for(&file, &gpu(8), None), Some(QUICK_LAUNCH_CONTEXT));
        assert_eq!(quick_launch_context_for(&file, &gpu(1), None), None, "1 GiB of overhead alone fills it");
        assert_eq!(quick_launch_context_for(&d.path().join("missing.gguf"), &gpu(8), None), None);
        std::fs::write(&file, b"not a model").unwrap();
        assert_eq!(quick_launch_context_for(&file, &gpu(8), None), None);
    }

    /// Gemma 3 27B as llama.cpp reads it: 62 layers, 16 KV heads of 128+128, a 1024-token
    /// window in 5 of every 6 layers.
    fn gemma3_27b() -> GgufInfo {
        GgufInfo {
            architecture: Some("gemma3".into()),
            block_count: Some(62),
            head_count_kv: Some(16),
            key_length: Some(128),
            value_length: Some(128),
            context_length: Some(131_072),
            sliding_window: Some(1024),
            ..Default::default()
        }
    }

    #[test]
    fn sliding_window_layers_keep_only_the_window() {
        let w = window_layout(&gemma3_27b()).unwrap();
        assert_eq!(w.window, 1024);
        assert_eq!(w.swa.iter().filter(|s| !**s).count(), 10, "layers 5, 11, ..., 59 are global");
        let i = input_from_gguf(&gemma3_27b(), 16 * GIB, 131_072, "f16", 32 * GIB, 64 * GIB).unwrap();
        let e = estimate(&i);
        // 10 global layers: 131072 * 10 * 16 * 256 * 2 = 10 GiB (the naive formula said 62 GiB).
        // 52 window layers: (1024 + 512) tokens * 52 * 16 * 256 * 2.
        assert_eq!(e.kv_cache_bytes, 10 * GIB + 1536 * 52 * 16 * 256 * 2);
        assert!(e.notes.iter().any(|n| n.contains("52 of 62 layers keep only the last 1024 tokens")), "{:?}", e.notes);
        // Four slots keep four windows.
        let budget = gpu(32);
        let four = input_for_budget(&gemma3_27b(), GIB, 131_072, "f16", &budget, 4).unwrap();
        assert_eq!(four.swa_tokens, 4608);
        // Gemma 3 without a window key, and unknown architectures, use full attention.
        let plain = GgufInfo { sliding_window: None, ..gemma3_27b() };
        assert!(window_layout(&plain).is_none());
        let other = GgufInfo { architecture: Some("llama".into()), ..gemma3_27b() };
        assert!(window_layout(&other).is_none());
    }

    #[test]
    fn gpt_oss_and_gemma4_windows() {
        // gpt-oss-20b: 24 layers, every other one a 128-token window, 8 KV heads of 64+64.
        let oss = GgufInfo {
            architecture: Some("gpt-oss".into()),
            block_count: Some(24),
            head_count_kv: Some(8),
            key_length: Some(64),
            value_length: Some(64),
            sliding_window: Some(128),
            ..Default::default()
        };
        let i = input_from_gguf(&oss, 12 * GIB, 131_072, "f16", 24 * GIB, 64 * GIB).unwrap();
        assert_eq!(i.swa_layers, 12);
        assert_eq!(estimate(&i).kv_cache_bytes, 131_072 * 12 * 8 * 128 * 2 + 768 * 12 * 8 * 128 * 2);
        // Gemma 4: a per-layer pattern, wider window heads, two layers sharing an earlier cache.
        let g4 = GgufInfo {
            architecture: Some("gemma4".into()),
            block_count: Some(6),
            head_count_kv: Some(4),
            key_length: Some(512),
            value_length: Some(512),
            key_length_swa: Some(256),
            value_length_swa: Some(256),
            sliding_window: Some(512),
            sliding_window_layers: Some(vec![true, true, false, true, true, false]),
            shared_kv_layers: Some(2),
            ..Default::default()
        };
        let i = input_from_gguf(&g4, 0, 8192, "f16", GIB, GIB).unwrap();
        // Layers 0..4 keep a cache: 0, 1, 3 window, 2 global.
        assert_eq!((i.swa_layers, i.kv_head_layers), (3, Some(4)));
        assert_eq!(estimate(&i).kv_cache_bytes, 8192 * 4 * 1024 * 2 + 1024 * 3 * 4 * 512 * 2);
        // Gemma 4 without its pattern array cannot be laid out.
        assert!(window_layout(&GgufInfo { sliding_window_layers: None, ..g4 }).is_none());
    }

    #[test]
    fn overhead_grows_with_context_and_vocabulary() {
        let none = GgufInfo::default();
        assert_eq!(overhead_bytes(&none, 1 << 20), OVERHEAD_BYTES);
        let qwen9b = GgufInfo { embedding_length: Some(4096), vocab_size: Some(248_320), ..Default::default() };
        let at_231k = overhead_bytes(&qwen9b, 231_000) as f64 / GIB as f64;
        assert!((4.0..5.5).contains(&at_231k), "{at_231k}");
        let small = GgufInfo { embedding_length: Some(1536), vocab_size: Some(151_936), ..Default::default() };
        assert!(overhead_bytes(&small, 32_768) < GIB);
    }

    fn pc(gpus: &[(GpuVendor, u64, Option<u64>)]) -> HardwareInfo {
        let mut h = mac(64);
        h.gpus = gpus
            .iter()
            .map(|(vendor, gib, used)| crate::hardware::Gpu {
                name: "GPU".into(),
                vendor: *vendor,
                vram_total_mb: gib * 1024,
                vram_used_mb: *used,
                driver: None,
                utilization_pct: None,
                temperature_c: None,
                unified: false,
            })
            .collect();
        h
    }

    #[test]
    fn two_cards_add_up_and_small_igpus_do_not() {
        let two = pc(&[(GpuVendor::Nvidia, 24, None), (GpuVendor::Nvidia, 24, None)]);
        assert_eq!(memory_budget(&two, None).vram_bytes, 47 * GIB, "1 GiB per extra card is left for its buffers");
        let with_igpu = pc(&[(GpuVendor::Nvidia, 24, None), (GpuVendor::Intel, 2, None)]);
        assert_eq!(memory_budget(&with_igpu, None).vram_bytes, 24 * GIB);
        assert_eq!(counted_gpus(&with_igpu).len(), 1);
    }

    #[test]
    fn library_estimate_counts_used_memory_projector_and_slots() {
        let info = long_context_model();
        let hw = pc(&[(GpuVendor::Nvidia, 24, Some(4 * 1024)), (GpuVendor::Nvidia, 24, Some(0))]);
        let e = library_estimate(&info, 20 * GIB, GIB, 32_768, "f16", &hw, None, true).unwrap();
        assert_eq!(e.vram_bytes, 43 * GIB);
        assert_eq!(e.total_bytes, 21 * GIB + 3 * GIB + GIB);
        assert!(e.notes.iter().any(|n| n.contains("across 2 GPUs")), "{:?}", e.notes);
        assert!(e.notes.iter().any(|n| n.contains("4.0 GiB of GPU memory is in use")), "{:?}", e.notes);
        assert!(e.notes.iter().any(|n| n.contains("Vision projector")), "{:?}", e.notes);
        // While Anvil's own engine holds memory, used memory is not taken off.
        let e = library_estimate(&info, 20 * GIB, 0, 32_768, "f16", &hw, None, false).unwrap();
        assert_eq!(e.vram_bytes, 47 * GIB);
        assert!(!e.notes.iter().any(|n| n.contains("Vision")));
    }

    #[test]
    fn discrete_gpu_budget_uses_the_largest_card_and_all_ram() {
        let mut h = mac(128);
        h.gpus[0].vendor = GpuVendor::Nvidia;
        h.gpus[0].vram_total_mb = 32 * 1024;
        let b = memory_budget(&h, Some(0.5));
        assert!(!b.unified);
        assert_eq!((b.vram_bytes, b.ram_bytes), (32 * GIB, 128 * GIB));
    }
}
