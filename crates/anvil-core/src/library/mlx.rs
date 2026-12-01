//! MLX models: whole Hugging Face repos of safetensors shards (mostly `mlx-community/*`), served
//! by `mlx_lm.server` on Apple Silicon. Unlike a GGUF, an MLX model is a folder: `config.json`
//! (with a `quantization` block), the tokenizer files and one or more `*.safetensors` shards
//! listed in `model.safetensors.index.json`.
//!
//! Anvil keeps them in the shared models folder under `mlx/<owner>/<name>/`, so the GGUF scan
//! never sees them and `mlx_lm.server --model <that folder>` loads them without touching the
//! Hugging Face cache. Pure logic except [`scan`] and [`check_folder`], which read the folder.
//!
//! Quantization (checked against mlx-community `config.json` files on 2026-12-01):
//! - affine (the default, no `mode` key in older repos): `{"group_size": 64, "bits": 4}`. Every
//!   group of `group_size` weights also stores an fp16 scale and an fp16 bias, so the cost per
//!   weight is `bits + 32 / group_size` (4.5 for 4-bit, 8.5 for 8-bit).
//! - `mode: "mxfp4"`: `{"group_size": 32, "bits": 4, "mode": "mxfp4"}` (gpt-oss). One 8-bit shared
//!   scale per group: `bits + 8 / group_size` (4.25).
//! - Mixed precision: per-layer overrides appear as extra object keys inside `quantization`
//!   (`"model.layers.0.mlp.gate": {"group_size": 64, "bits": 8}`). The top-level bits are what
//!   most weights use, so the label says "mixed" and the estimate uses the top level.
//! - Newer repos repeat the block as `quantization_config`; vision-language conversions
//!   (mlx-vlm) may nest it under `text_config`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{fit_label, FitLabel};
use super::hub::HubData;
use crate::hf::HfFile;
use crate::{Error, Result};

/// The folder under the shared models folder that holds MLX models.
pub const MLX_SUBDIR: &str = "mlx";

/// What a repo's `config.json` says about its quantization.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MlxQuant {
    pub bits: u32,
    pub group_size: u32,
    /// `affine` (default), `mxfp4`, `mxfp8` or `nvfp4`.
    pub mode: String,
    /// Some layers use other settings (per-layer overrides).
    pub mixed: bool,
    /// Storage cost per weight, scales included.
    pub bits_per_weight: f64,
}

/// Bits stored per weight for a quantization: affine adds an fp16 scale and bias per group
/// (`32 / group_size`); the microscaling modes add one 8-bit scale per group (`8 / group_size`).
pub fn bits_per_weight(bits: u32, group_size: u32, mode: &str) -> f64 {
    let g = group_size.max(1) as f64;
    let overhead = match mode {
        "mxfp4" | "mxfp8" | "nvfp4" => 8.0 / g,
        _ => 32.0 / g,
    };
    bits as f64 + overhead
}

/// The quantization of an MLX repo from its `config.json`: `quantization`, else
/// `quantization_config`, else the same under `text_config`. `None` for an unquantized model
/// (bf16 weights) or a body that is not JSON.
pub fn parse_quant(config_json: &str) -> Option<MlxQuant> {
    let v: serde_json::Value = serde_json::from_str(config_json).ok()?;
    let q = ["quantization", "quantization_config"]
        .iter()
        .find_map(|k| v.get(*k).filter(|q| q.get("bits").is_some()))
        .or_else(|| {
            let t = v.get("text_config")?;
            ["quantization", "quantization_config"].iter().find_map(|k| t.get(*k).filter(|q| q.get("bits").is_some()))
        })?;
    let bits = q.get("bits")?.as_u64()? as u32;
    let group_size = q.get("group_size").and_then(|g| g.as_u64()).unwrap_or(64) as u32;
    let mode = q.get("mode").and_then(|m| m.as_str()).unwrap_or("affine").to_string();
    let mixed = q.as_object().is_some_and(|o| o.values().any(|x| x.is_object()));
    Some(MlxQuant { bits_per_weight: bits_per_weight(bits, group_size, &mode), bits, group_size, mode, mixed })
}

/// A short label: `4-bit (4.5 bpw)`, `MXFP4 (4.25 bpw)`, with `, mixed` when layers differ.
pub fn quant_label(q: &MlxQuant) -> String {
    let head = if q.mode == "affine" { format!("{}-bit", q.bits) } else { q.mode.to_ascii_uppercase() };
    let bpw = format!("{:.2}", q.bits_per_weight);
    let bpw = bpw.trim_end_matches('0').trim_end_matches('.');
    format!("{head} ({bpw} bpw{})", if q.mixed { ", mixed" } else { "" })
}

/// Bytes of weights for `params_b` billion parameters at `bits_per_weight`.
pub fn estimate_bytes(params_b: f64, bits_per_weight: f64) -> u64 {
    (params_b.max(0.0) * 1e9 * bits_per_weight / 8.0) as u64
}

/// `owner/name` with no path tricks: what a Hugging Face model id looks like.
pub fn valid_repo_id(repo: &str) -> bool {
    let parts: Vec<&str> = repo.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|p| !p.is_empty() && *p != "." && *p != ".." && p.len() <= 96 && p.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)))
}

/// Where a repo goes: `<models>/mlx/<owner>/<name>`.
pub fn repo_dir(models_dir: &Path, repo: &str) -> Result<PathBuf> {
    if !valid_repo_id(repo) {
        return Err(Error::Invalid(format!("'{repo}' is not a Hugging Face repo id (owner/name)")));
    }
    let (owner, name) = repo.split_once('/').unwrap();
    Ok(models_dir.join(MLX_SUBDIR).join(owner).join(name))
}

/// Where one file of a repo goes, keeping its folders inside the repo
/// (`<models>/mlx/<owner>/<name>/<path>`). Rejects paths that could leave that folder.
pub fn dest_for(models_dir: &Path, repo: &str, path: &str) -> Result<PathBuf> {
    let dir = repo_dir(models_dir, repo)?;
    let bad = path.is_empty() || path.contains(['\\', ':']) || path.starts_with('/') || path.split('/').any(|c| c.is_empty() || c == "." || c == "..");
    if bad {
        return Err(Error::Invalid(format!("'{path}' is not a file in the repo")));
    }
    Ok(path.split('/').fold(dir, |d, c| d.join(c)))
}

/// The files of a repo listing that make the model: everything except dotfiles
/// (`.gitattributes`), GGUF files (some repos carry both) and Python files (custom model code
/// that would need `--trust-remote-code`, which Anvil leaves off).
pub fn snapshot_files(files: &[HfFile]) -> Vec<HfFile> {
    files
        .iter()
        .filter(|f| {
            let name = f.path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
            !name.starts_with('.') && !name.ends_with(".gguf") && !name.ends_with(".py")
        })
        .cloned()
        .collect()
}

/// Whether a repo listing is an MLX model: it needs `config.json` and safetensors weights. The
/// error says what is wrong (a GGUF repo, a repo with no weights).
pub fn check_listing(repo: &str, files: &[HfFile]) -> Result<()> {
    let has = |n: &str| files.iter().any(|f| f.path == n);
    let safetensors = files.iter().any(|f| f.path.ends_with(".safetensors"));
    if safetensors && has("config.json") {
        return Ok(());
    }
    if files.iter().any(|f| f.path.to_ascii_lowercase().ends_with(".gguf")) {
        return Err(Error::Invalid(format!("{repo} holds GGUF files, not an MLX model; download it from Discover for llama.cpp, or pick an mlx-community repo")));
    }
    Err(Error::Invalid(format!("{repo} has no config.json and safetensors weights, so mlx_lm.server cannot load it")))
}

/// What one MLX folder holds.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MlxLocalModel {
    /// `owner/name` (from the folder layout).
    pub repo: String,
    /// The folder `mlx_lm.server --model` is given.
    pub path: String,
    pub bytes: u64,
    pub quant: Option<MlxQuant>,
    /// Every file the model needs is there and no download is unfinished.
    pub complete: bool,
    /// What is missing or unfinished, when not complete.
    pub missing: Vec<String>,
}

/// Check one model folder: `config.json`, a tokenizer, and every shard named in
/// `model.safetensors.index.json` (or at least one `*.safetensors` without an index), with no
/// `.part` files left by an unfinished download.
pub fn check_folder(dir: &Path) -> (bool, Vec<String>) {
    let mut missing = Vec::new();
    let names: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).collect())
        .unwrap_or_default();
    let has = |n: &str| names.iter().any(|x| x == n);
    for n in ["config.json"] {
        if !has(n) {
            missing.push(n.to_string());
        }
    }
    if !has("tokenizer_config.json") && !has("tokenizer.json") {
        missing.push("tokenizer_config.json".into());
    }
    match std::fs::read_to_string(dir.join("model.safetensors.index.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()) {
        Some(index) => {
            let mut shards: Vec<String> = index
                .get("weight_map")
                .and_then(|w| w.as_object())
                .map(|w| w.values().filter_map(|v| v.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            shards.sort();
            shards.dedup();
            for s in shards {
                if !has(&s) {
                    missing.push(s);
                }
            }
        }
        None => {
            if !names.iter().any(|n| n.ends_with(".safetensors")) {
                missing.push("*.safetensors".into());
            }
        }
    }
    for n in names.iter().filter(|n| n.ends_with(".part")) {
        missing.push(format!("{n} (download unfinished)"));
    }
    (missing.is_empty(), missing)
}

fn folder_bytes(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| match e.metadata() {
                    Ok(m) if m.is_dir() => folder_bytes(&e.path()),
                    Ok(m) => m.len(),
                    Err(_) => 0,
                })
                .sum()
        })
        .unwrap_or(0)
}

/// Every MLX model folder under `<models>/mlx/<owner>/<name>`, sorted by repo id.
pub fn scan(models_dir: &Path) -> Vec<MlxLocalModel> {
    let root = models_dir.join(MLX_SUBDIR);
    let dirs = |p: &Path| -> Vec<(String, PathBuf)> {
        std::fs::read_dir(p)
            .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).filter_map(|e| Some((e.file_name().into_string().ok()?, e.path()))).collect())
            .unwrap_or_default()
    };
    let mut out = Vec::new();
    for (owner, odir) in dirs(&root) {
        if owner.starts_with('.') {
            continue;
        }
        for (name, mdir) in dirs(&odir) {
            if name.starts_with('.') {
                continue;
            }
            let (complete, missing) = check_folder(&mdir);
            let quant = std::fs::read_to_string(mdir.join("config.json")).ok().and_then(|t| parse_quant(&t));
            out.push(MlxLocalModel { repo: format!("{owner}/{name}"), path: mdir.display().to_string(), bytes: folder_bytes(&mdir), quant, complete, missing });
        }
    }
    out.sort_by(|a, b| a.repo.to_ascii_lowercase().cmp(&b.repo.to_ascii_lowercase()));
    out
}

/// A curated MLX download: a hub model's MLX build, or one of the small test models.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MlxSuggestion {
    /// The hub model id, or the repo name for the extras.
    pub id: String,
    pub hub_id: Option<String>,
    pub name: String,
    pub repo: String,
    /// "4bit", "8bit", "MXFP4".
    pub label: String,
    pub bits: u32,
    pub bits_per_weight: f64,
    /// Download size (the whole repo).
    pub bytes: u64,
    /// "hybrid", "always", "effort" or "none" (from the hub), so the UI can say whether the
    /// thinking switch matters.
    pub thinking: String,
    pub summary: String,
}

/// Small models outside the hub, for a first test: (repo, name, bits, group size, bytes, thinking, summary).
/// Sizes from the Hugging Face tree API on 2026-12-01.
const EXTRAS: &[(&str, &str, u32, u32, u64, &str, &str)] = &[(
    "mlx-community/Qwen3-1.7B-4bit",
    "Qwen3 1.7B",
    4,
    64,
    984_014_117,
    "hybrid",
    "About 1 GB: the quickest way to check that MLX works on this Mac. Plain mlx-lm conversion of a model mlx_lm has supported since 2025.",
)];

/// The MLX downloads Anvil suggests: the small test models first, then every hub model with an
/// MLX build, each build smallest first.
pub fn suggestions(hub: &HubData) -> Vec<MlxSuggestion> {
    let mut out: Vec<MlxSuggestion> = EXTRAS
        .iter()
        .map(|(repo, name, bits, g, bytes, thinking, summary)| MlxSuggestion {
            id: repo.rsplit('/').next().unwrap_or(repo).to_ascii_lowercase(),
            hub_id: None,
            name: name.to_string(),
            repo: repo.to_string(),
            label: format!("{bits}bit"),
            bits: *bits,
            bits_per_weight: bits_per_weight(*bits, *g, "affine"),
            bytes: *bytes,
            thinking: thinking.to_string(),
            summary: summary.to_string(),
        })
        .collect();
    for m in &hub.models {
        let mut builds = m.mlx.clone();
        builds.sort_by_key(|b| b.bytes);
        for b in builds {
            out.push(MlxSuggestion {
                id: format!("{}-mlx-{}", m.id, b.label.to_ascii_lowercase()),
                hub_id: Some(m.id.clone()),
                name: m.name.clone(),
                repo: b.repo.clone(),
                label: b.label.clone(),
                bits: b.bits,
                bits_per_weight: bits_per_weight(b.bits, b.group_size, &b.mode),
                bytes: b.bytes,
                thinking: m.settings.thinking.clone(),
                summary: m.notes.clone(),
            });
        }
    }
    out
}

/// Fit of an MLX model on a Mac: the weights plus 20% for the KV cache and activations against
/// the GPU's share of unified memory (the same rule as a GGUF, see `catalog::fit_label`).
pub fn fit(bytes: u64, vram_bytes: u64, ram_bytes: u64) -> FitLabel {
    fit_label(bytes, vram_bytes, ram_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const QWEN3_CONFIG: &str = include_str!("../../tests/fixtures/mlx/qwen3-1.7b-4bit_config.json");
    const GPT_OSS_CONFIG: &str = include_str!("../../tests/fixtures/mlx/gpt-oss-20b-mxfp4_config.json");
    const QWEN36_CONFIG: &str = include_str!("../../tests/fixtures/mlx/qwen3.6-35b-a3b-4bit_config.json");
    const LLAMA8_CONFIG: &str = include_str!("../../tests/fixtures/mlx/llama-3.1-8b-8bit_config.json");
    const QWEN35_TREE: &str = include_str!("../../tests/fixtures/mlx/qwen3.5-9b-4bit_tree.json");

    #[test]
    fn reads_the_quantization_of_real_repos() {
        let q = parse_quant(QWEN3_CONFIG).unwrap();
        assert_eq!((q.bits, q.group_size, q.mode.as_str(), q.mixed), (4, 64, "affine", false));
        assert_eq!(q.bits_per_weight, 4.5);
        assert_eq!(quant_label(&q), "4-bit (4.5 bpw)");

        let q = parse_quant(GPT_OSS_CONFIG).unwrap();
        assert_eq!((q.bits, q.group_size, q.mode.as_str(), q.mixed), (4, 32, "mxfp4", true));
        assert_eq!(q.bits_per_weight, 4.25);
        assert_eq!(quant_label(&q), "MXFP4 (4.25 bpw, mixed)");

        let q = parse_quant(QWEN36_CONFIG).unwrap();
        assert!(q.mixed);
        assert_eq!(quant_label(&q), "4-bit (4.5 bpw, mixed)");

        let q = parse_quant(LLAMA8_CONFIG).unwrap();
        assert_eq!((q.bits, q.bits_per_weight), (8, 8.5));
    }

    #[test]
    fn quantization_in_other_places_or_none() {
        let nested = r#"{"text_config":{"quantization_config":{"bits":8,"group_size":32}}}"#;
        let q = parse_quant(nested).unwrap();
        assert_eq!((q.bits, q.bits_per_weight), (8, 9.0));
        assert_eq!(parse_quant(r#"{"model_type":"qwen3","torch_dtype":"bfloat16"}"#), None);
        assert_eq!(parse_quant("not json"), None);
    }

    #[test]
    fn estimates_sizes_from_bits_per_weight() {
        // Qwen3.5 9B (9.7B parameters) at 4.5 bpw: about 5.5 GB; the repo is 5.98 GB because
        // embeddings and norms stay unquantized.
        let b = estimate_bytes(9.7, 4.5);
        assert!((5_400_000_000..5_500_000_000).contains(&b), "{b}");
        assert_eq!(estimate_bytes(-1.0, 4.5), 0);
    }

    #[test]
    fn repo_ids_and_destinations_stay_inside_the_mlx_folder() {
        let m = Path::new("/models");
        assert!(valid_repo_id("mlx-community/Qwen3-1.7B-4bit"));
        for bad in ["mlx-community", "a/b/c", "../x", "a/..", "a/b c", "a/", "/b", "a\\b/c"] {
            assert!(!valid_repo_id(bad), "{bad}");
        }
        let d = dest_for(m, "mlx-community/Qwen3-1.7B-4bit", "config.json").unwrap();
        assert_eq!(d, m.join("mlx").join("mlx-community").join("Qwen3-1.7B-4bit").join("config.json"));
        let d = dest_for(m, "o/n", "sub/file.json").unwrap();
        assert_eq!(d, m.join("mlx").join("o").join("n").join("sub").join("file.json"));
        for bad in ["", "../x", "a/../../x", "/etc/passwd", "a\\b", "c:x", "a//b"] {
            assert!(dest_for(m, "o/n", bad).is_err(), "{bad}");
        }
        assert!(repo_dir(m, "nope").is_err());
    }

    #[test]
    fn a_snapshot_is_every_model_file_of_the_repo() {
        let all = crate::hf::parse_tree_all(QWEN35_TREE).unwrap();
        assert!(all.iter().any(|f| f.path == ".gitattributes"));
        let files = snapshot_files(&all);
        let names: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert!(!names.contains(&".gitattributes"));
        for need in ["config.json", "model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors", "model.safetensors.index.json", "tokenizer_config.json", "chat_template.jinja"] {
            assert!(names.contains(&need), "{need}");
        }
        assert!(files.iter().filter(|f| f.path.ends_with(".safetensors")).all(|f| f.sha256.is_some() && f.size > 1_000_000));
        check_listing("mlx-community/Qwen3.5-9B-4bit", &files).unwrap();
        // The GGUF filter still only keeps GGUF files.
        assert!(crate::hf::parse_tree(QWEN35_TREE).unwrap().is_empty());
        let py = vec![HfFile { path: "modeling_x.py".into(), size: 1, sha256: None, quant: None }];
        assert!(snapshot_files(&py).is_empty());
    }

    #[test]
    fn listings_that_are_not_mlx_models_are_refused_with_a_reason() {
        let gguf = vec![HfFile { path: "m-Q4_K_M.gguf".into(), size: 1, sha256: None, quant: None }];
        assert!(check_listing("x/y-GGUF", &gguf).unwrap_err().to_string().contains("GGUF"));
        let none = vec![HfFile { path: "README.md".into(), size: 1, sha256: None, quant: None }];
        assert!(check_listing("x/y", &none).unwrap_err().to_string().contains("config.json"));
    }

    #[test]
    fn scans_complete_and_unfinished_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let models = tmp.path();
        let done = repo_dir(models, "mlx-community/Qwen3-1.7B-4bit").unwrap();
        std::fs::create_dir_all(&done).unwrap();
        std::fs::write(done.join("config.json"), QWEN3_CONFIG).unwrap();
        std::fs::write(done.join("tokenizer_config.json"), "{}").unwrap();
        std::fs::write(done.join("model.safetensors"), vec![0u8; 100]).unwrap();
        std::fs::write(done.join("model.safetensors.index.json"), r#"{"weight_map":{"a":"model.safetensors","b":"model.safetensors"}}"#).unwrap();

        let half = repo_dir(models, "mlx-community/Qwen3.5-9B-4bit").unwrap();
        std::fs::create_dir_all(&half).unwrap();
        std::fs::write(half.join("config.json"), QWEN3_CONFIG).unwrap();
        std::fs::write(half.join("tokenizer.json"), "{}").unwrap();
        std::fs::write(half.join("model-00001-of-00002.safetensors"), "x").unwrap();
        std::fs::write(half.join("model-00002-of-00002.safetensors.part"), "x").unwrap();
        std::fs::write(half.join("model.safetensors.index.json"), r#"{"weight_map":{"a":"model-00001-of-00002.safetensors","b":"model-00002-of-00002.safetensors"}}"#).unwrap();

        let found = scan(models);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].repo, "mlx-community/Qwen3-1.7B-4bit");
        assert!(found[0].complete, "{:?}", found[0].missing);
        assert!(found[0].bytes > 100);
        assert_eq!(found[0].quant.as_ref().map(|q| q.bits), Some(4));
        assert!(!found[1].complete);
        assert!(found[1].missing.iter().any(|m| m == "model-00002-of-00002.safetensors"));
        assert!(found[1].missing.iter().any(|m| m.contains("unfinished")));
        assert!(scan(&models.join("nothing")).is_empty());
    }

    #[test]
    fn suggestions_cover_the_test_model_and_hub_builds() {
        let hub = super::super::hub::bundled();
        let s = suggestions(&hub);
        assert_eq!(s[0].repo, "mlx-community/Qwen3-1.7B-4bit");
        assert!(s.iter().all(|x| valid_repo_id(&x.repo) && x.bytes > 0 && x.bits_per_weight > 4.0));
        let ids: Vec<&str> = s.iter().map(|x| x.id.as_str()).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), ids.len(), "unique ids");
        let q4 = s.iter().position(|x| x.repo == "mlx-community/Qwen3.5-4B-4bit").unwrap();
        let q8 = s.iter().position(|x| x.repo == "mlx-community/Qwen3.5-4B-8bit").unwrap();
        assert!(q4 < q8, "smallest build first");
        let oss = s.iter().find(|x| x.hub_id.as_deref() == Some("gpt-oss-20b")).unwrap();
        assert_eq!((oss.label.as_str(), oss.bits_per_weight), ("MXFP4", 4.25));
        assert_eq!(fit(1_000_000_000, 16_000_000_000, 0), FitLabel::Fits);
    }
}
