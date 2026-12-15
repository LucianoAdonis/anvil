//! "Will it fit?": weights + KV cache + recurrent state + overhead against VRAM and RAM.
//!
//! Two refinements over the naive formula:
//! - Hybrid attention (`attention_layout`): Qwen3-Next, Qwen3.5 and Qwen3.6 keep a KV cache in
//!   only every n-th layer (`<arch>.full_attention_interval`); Jamba, Nemotron-H, Granite 4 and
//!   LFM2 mark the layers without one by a zero in a per-layer `head_count_kv` array. The other
//!   layers hold a fixed-size recurrent state per sequence instead of a cache that grows with
//!   the context.
//! - Unified memory (`memory_budget`): on Apple Silicon the GPU shares system RAM, and macOS
//!   lets it wire only about 75% of it by default, so counting all of RAM as VRAM overstates
//!   what fits.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::gguf::GgufInfo;
use crate::hardware::HardwareInfo;

pub const GIB: u64 = 1 << 30;

/// The flat allowance every estimate adds for compute buffers, the GPU runtime and similar.
/// llama.cpp's real compute buffers grow with the model and the context (about 0.2 GiB for a
/// 1.5B model at 32K, 4.8 GiB for Qwen3.5-9B at 231K on a Mac), so the "applied" panel names
/// the gap when it matters.
pub const OVERHEAD_BYTES: u64 = GIB;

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
    let kv_cache_bytes_f64 =
        input.context as f64 * head_layers as f64 * (input.key_length + input.value_length) as f64 * input.kv_bytes_per_element;
    let kv_cache_bytes = kv_cache_bytes_f64.ceil() as u64;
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
/// `cache_type` is unknown. Overhead is 1 GiB. The attention layout (`attention_layout`) sets the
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
            let dim = embedding_length / head_count;
            (dim, dim)
        }
    };
    let hybrid = layout.source != "uniform";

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
        overhead_bytes: OVERHEAD_BYTES,
        kv_layers: hybrid.then_some(layout.kv_layers),
        kv_head_layers: hybrid.then_some(layout.kv_head_layers),
        recurrent_state_bytes: layout.recurrent_state_bytes,
        slots: slots.max(1),
        unified_memory: budget.unified,
    })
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
        assert_eq!(i.overhead_bytes, GIB);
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
        assert_eq!(e.total_bytes, 21 * GIB + 5 * GIB + 30 * 548_864 * 4 + GIB);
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
