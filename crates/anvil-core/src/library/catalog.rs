//! Suggested models: a short curated starter list, each a single Hugging Face GGUF download.
//!
//! Sizes are exact byte counts of the files (checked 2026-11-25/28 against Hugging Face and
//! downloaded copies on the reference PC). Publishers replace files; recheck before a release.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SuggestedModel {
    pub id: String,
    pub name: String,
    /// e.g. "9B dense", "35B total / 3B active MoE".
    pub params: String,
    pub repo: String,
    /// Path of the file inside the repo.
    pub file: String,
    pub bytes: u64,
    pub quant: String,
    /// "starter", "workstation" or "large".
    pub tier: String,
    pub summary: String,
    pub engines: Vec<String>,
}

fn m(id: &str, name: &str, params: &str, repo: &str, file: &str, bytes: u64, quant: &str, tier: &str, summary: &str) -> SuggestedModel {
    SuggestedModel {
        id: id.into(),
        name: name.into(),
        params: params.into(),
        repo: repo.into(),
        file: file.into(),
        bytes,
        quant: quant.into(),
        tier: tier.into(),
        summary: summary.into(),
        engines: vec!["lmstudio".into(), "llamacpp".into(), "ollama".into()],
    }
}

pub fn suggested() -> Vec<SuggestedModel> {
    vec![
        m("qwen3.5-4b-q4", "Qwen3.5 4B", "4B dense", "unsloth/Qwen3.5-4B-GGUF", "Qwen3.5-4B-Q4_K_M.gguf", 2_740_937_888, "Q4_K_M", "starter",
          "Small and quick. Runs on most GPUs with 6 GB of VRAM, or on the CPU."),
        m("qwen3.5-9b-q4", "Qwen3.5 9B", "9B dense", "unsloth/Qwen3.5-9B-GGUF", "Qwen3.5-9B-Q4_K_M.gguf", 5_680_522_464, "Q4_K_M", "starter",
          "A good first download: capable, and fits 8 to 12 GB GPUs with room for context."),
        m("qwen3.5-27b-q4", "Qwen3.5 27B", "27B dense", "unsloth/Qwen3.5-27B-GGUF", "Qwen3.5-27B-Q4_K_M.gguf", 16_740_812_704, "Q4_K_M", "workstation",
          "Larger dense model for 24 GB GPUs; slower per token than a mixture-of-experts model of similar quality."),
        m("qwen3.8-27b-q4xl", "Qwen3.8 27B", "27B dense", "unsloth/Qwen3.8-27B-GGUF", "Qwen3.8-UD-Q4_K_XL.gguf", 17_559_178_144, "UD-Q4_K_XL", "workstation",
          "Strong coding and agent model; Unsloth dynamic quant. Needs 24 GB of VRAM for long contexts."),
        m("qwen3.6-35b-a3b-q4xl", "Qwen3.6 35B A3B", "35B total / 3B active MoE", "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", 22_853_663_008, "UD-Q4_K_XL", "workstation",
          "Very fast for its size (only 3B parameters active per token). The reference model for Anvil's benchmarks."),
    ]
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FitLabel {
    /// File plus 20% headroom fits in VRAM.
    Fits,
    /// Fits in VRAM only without much context headroom (file <= VRAM).
    Tight,
    /// Needs part of the model in system RAM (file <= VRAM + 70% of RAM).
    Offload,
    TooBig,
}

/// Quick fit label for a model file of `bytes` on a machine (no header needed):
/// bytes * 1.2 <= vram -> Fits; bytes <= vram -> Tight; bytes <= vram + 0.7 * ram -> Offload;
/// otherwise TooBig. Use f64 arithmetic. With vram == 0 (no GPU) the first two never apply.
pub fn fit_label(bytes: u64, vram_bytes: u64, ram_bytes: u64) -> FitLabel {
    let b = bytes as f64;
    let v = vram_bytes as f64;
    let r = ram_bytes as f64;

    if v > 0.0 && b * 1.2 <= v {
        return FitLabel::Fits;
    }
    if b <= v {
        return FitLabel::Tight;
    }
    if b <= v + 0.7 * r {
        return FitLabel::Offload;
    }
    FitLabel::TooBig
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1_000_000_000;

    #[test]
    fn list_is_sane() {
        let s = suggested();
        assert!(s.len() >= 5);
        for x in &s {
            assert!(x.file.to_lowercase().ends_with(".gguf"));
            assert!(x.repo.contains('/'));
            assert!(x.bytes > GB);
            assert!(["starter", "workstation", "large"].contains(&x.tier.as_str()));
        }
        let mut ids: Vec<_> = s.iter().map(|x| &x.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), s.len());
    }

    #[test]
    fn labels() {
        assert_eq!(fit_label(5 * GB, 32 * GB, 128 * GB), FitLabel::Fits);
        assert_eq!(fit_label(10 * GB, 12 * GB, 32 * GB), FitLabel::Fits);
        assert_eq!(fit_label(11 * GB, 12 * GB, 32 * GB), FitLabel::Tight);
        assert_eq!(fit_label(12 * GB, 12 * GB, 32 * GB), FitLabel::Tight);
        assert_eq!(fit_label(20 * GB, 8 * GB, 32 * GB), FitLabel::Offload);
        assert_eq!(fit_label(80 * GB, 8 * GB, 32 * GB), FitLabel::TooBig);
        assert_eq!(fit_label(3 * GB, 0, 16 * GB), FitLabel::Offload);
        assert_eq!(fit_label(3 * GB, 0, 2 * GB), FitLabel::TooBig);
    }
}
