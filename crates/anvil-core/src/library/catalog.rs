//! Suggested models: a short curated starter list, each a single Hugging Face GGUF download.
//!
//! Everything except the Qwen3.6 MTP entry comes from the Model Hub dataset (`data/models.json`,
//! sizes checked against the Hugging Face tree API on 2026-11-30). Publishers replace files;
//! recheck before a release.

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

/// Starter picks taken from the Model Hub (`data/models.json`), so file names and byte sizes stay
/// in one place: (hub model id, quant label, id, tier, summary).
const HUB_PICKS: &[(&str, &str, &str, &str, &str)] = &[
    ("qwen3.5-4b", "Q4_K_M", "qwen3.5-4b-q4", "starter", "Small and quick. Runs on most GPUs with 6 GB of VRAM, or on the CPU."),
    ("qwen3.5-9b", "Q4_K_M", "qwen3.5-9b-q4", "starter", "A good first download: capable, and fits 8 to 12 GB GPUs with room for context."),
    ("qwen3.5-27b", "Q4_K_M", "qwen3.5-27b-q4", "workstation",
     "Larger dense model for 24 GB GPUs; slower per token than a mixture-of-experts model of similar quality."),
    ("qwen3.8-27b", "UD-Q4_K_XL", "qwen3.8-27b-q4xl", "workstation",
     "Strong coding and agent model; Unsloth dynamic quant. Needs 24 GB of VRAM for long contexts."),
];

fn params_text(h: &super::hub::HubModel) -> String {
    let total = h.params_b.map(|p| if p < 10.0 { format!("{p:.1}B") } else { format!("{p:.0}B") }).unwrap_or_else(|| "?".into());
    match h.active_params_b {
        Some(a) => format!("{total} total / {a}B active MoE"),
        None => format!("{total} dense"),
    }
}

pub fn suggested() -> Vec<SuggestedModel> {
    let hub = super::hub::bundled();
    let mut out: Vec<SuggestedModel> = HUB_PICKS
        .iter()
        .filter_map(|(hub_id, label, id, tier, summary)| {
            let (h, q) = super::hub::find_quant(&hub, hub_id, label)?;
            let f = q.files.first()?;
            Some(m(id, &h.name, &params_text(h), &h.gguf.repo, &f.path, f.bytes, &q.label, tier, summary))
        })
        .collect();
    // The MTP build Anvil's benchmarks use; it lives in its own repo, outside the hub list.
    out.push(m("qwen3.6-35b-a3b-q4xl", "Qwen3.6 35B A3B", "35B total / 3B active MoE", "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf", 22_853_663_008, "UD-Q4_K_XL", "workstation",
          "Very fast for its size (only 3B parameters active per token). The reference model for Anvil's benchmarks."));
    out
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
/// otherwise TooBig. Use wide integer ratios so exact thresholds agree with the planner.
pub fn fit_label(bytes: u64, vram_bytes: u64, ram_bytes: u64) -> FitLabel {
    let (b, v, r) = (u128::from(bytes), u128::from(vram_bytes), u128::from(ram_bytes));
    if v > 0 && b * 6 <= v * 5 {
        return FitLabel::Fits;
    }
    if b <= v {
        return FitLabel::Tight;
    }
    if b * 10 <= v * 10 + 7 * r {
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
        assert_eq!(s.len(), 5, "every hub pick must resolve");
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
        const GIB:u64=1<<30;
        assert_eq!(fit_label(63*GIB,0,90*GIB),FitLabel::Offload);
        assert_eq!(fit_label(63*GIB+1,0,90*GIB),FitLabel::TooBig);
        assert_eq!(fit_label(u64::MAX,u64::MAX,0),FitLabel::Tight);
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
