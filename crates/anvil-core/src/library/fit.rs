//! "Will it fit?": weights + KV cache + overhead against VRAM and RAM.

use serde::{Deserialize, Serialize};

use super::gguf::GgufInfo;

pub const GIB: u64 = 1 << 30;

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
}

/// Bytes per element for a llama.cpp KV cache type (case-insensitive):
/// f32 4; f16, fp16, bf16 2; q8_0 34/32; q5_1 24/32; q5_0 22/32; q4_1 20/32; q4_0 and iq4_nl 18/32.
/// Unknown types return `None`.
pub fn kv_bytes_per_element(cache_type: &str) -> Option<f64> {
    let lower = cache_type.to_lowercase();
    match lower.as_str() {
        "f32" => Some(4.0),
        "f16" | "fp16" | "bf16" => Some(2.0),
        "q8_0" => Some(34.0 / 32.0),
        "q5_1" => Some(24.0 / 32.0),
        "q5_0" => Some(22.0 / 32.0),
        "q4_1" => Some(20.0 / 32.0),
        "q4_0" | "iq4_nl" => Some(18.0 / 32.0),
        _ => None,
    }
}

/// kv = context * block_count * head_count_kv * (key_length + value_length) * bytes_per_element,
/// rounded up to a whole byte. total = weights + kv + overhead.
/// Verdict: total <= vram -> FitsVram (gpu_fraction 1.0); total <= vram + 0.8 * ram ->
/// PartialOffload (gpu_fraction = vram / total); otherwise DoesNotFit (gpu_fraction = vram / total).
/// A zero total gives FitsVram with fraction 1.0.
pub fn estimate(input: &FitInput) -> FitEstimate {
    let kv_cache_bytes_f64 = input.context as f64
        * input.block_count as f64
        * input.head_count_kv as f64
        * (input.key_length + input.value_length) as f64
        * input.kv_bytes_per_element;
    let kv_cache_bytes = kv_cache_bytes_f64.ceil() as u64;

    let total_bytes = input.weights_bytes.saturating_add(kv_cache_bytes).saturating_add(input.overhead_bytes);

    if total_bytes == 0 {
        return FitEstimate {
            kv_cache_bytes,
            total_bytes: 0,
            verdict: Verdict::FitsVram,
            gpu_fraction: 1.0,
        };
    }

    let vram = input.vram_bytes as f64;
    let ram = input.ram_bytes as f64;
    let total_f64 = total_bytes as f64;
    let gpu_fraction = vram / total_f64;

    if total_bytes <= input.vram_bytes {
        FitEstimate {
            kv_cache_bytes,
            total_bytes,
            verdict: Verdict::FitsVram,
            gpu_fraction: 1.0,
        }
    } else if total_bytes as f64 <= vram + 0.8 * ram {
        FitEstimate {
            kv_cache_bytes,
            total_bytes,
            verdict: Verdict::PartialOffload,
            gpu_fraction,
        }
    } else {
        FitEstimate {
            kv_cache_bytes,
            total_bytes,
            verdict: Verdict::DoesNotFit,
            gpu_fraction,
        }
    }
}

/// Build a `FitInput` from a GGUF header. `key_length` and `value_length` default to
/// `embedding_length / head_count` when the header lacks them. Returns `None` when `block_count`,
/// `head_count_kv`, or both the explicit lengths and the embedding/head pair are missing, or when
/// `cache_type` is unknown. Overhead is 1 GiB.
pub fn input_from_gguf(
    info: &GgufInfo,
    weights_bytes: u64,
    context: u64,
    cache_type: &str,
    vram_bytes: u64,
    ram_bytes: u64,
) -> Option<FitInput> {
    let block_count = info.block_count?;
    let head_count_kv = info.head_count_kv?;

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

    Some(FitInput {
        weights_bytes,
        block_count,
        head_count_kv,
        key_length,
        value_length,
        context,
        kv_bytes_per_element: kv_bpe,
        vram_bytes,
        ram_bytes,
        overhead_bytes: GIB,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
