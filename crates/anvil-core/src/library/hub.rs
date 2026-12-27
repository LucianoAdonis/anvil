//! Model Hub: a curated, versioned list of popular open-weight models (`data/models.json`) with
//! GGUF downloads, recommended settings and Artificial Analysis Intelligence Index scores, plus
//! frontier models for comparison. The dataset is bundled into the binary and can be refreshed
//! from GitHub; a refreshed copy is cached in the Anvil home. Schema: `docs/MODEL-HUB.md`.
//!
//! Everything here is pure except `refresh`, which only fetches and then calls `store_refreshed`.

pub mod manifest;
pub mod screen;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::{fit_label, FitLabel};
use crate::{Error, Result};

/// The dataset shipped with this build.
pub const BUNDLED_JSON: &str = include_str!("../../../../data/models.json");
/// The repo whose releases carry the model lists.
pub const DATA_REPO: &str = "LucianoAdonis/anvil";

/// `data/<file>` as it is in the release `tag` (not on `main`, so an unreleased merge never
/// reaches installed apps).
pub fn data_url(tag: &str, file: &str) -> String {
    format!("https://raw.githubusercontent.com/{DATA_REPO}/{tag}/data/{file}")
}

/// [`data_url`] at the newest Anvil release (read from github.com's `releases/latest` redirect,
/// which needs no API call).
pub async fn release_data_url(file: &str) -> Result<String> {
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    let resp = client.get(format!("https://github.com/{DATA_REPO}/releases/latest")).send().await?.error_for_status()?;
    let tag = crate::engines::install::tag_from_release_url(resp.url().as_str()).ok_or_else(|| Error::Other(format!("{DATA_REPO} has no latest release")))?;
    Ok(data_url(&tag, file))
}
/// Highest `schema` this build understands. A newer file is rejected rather than misread.
pub const SCHEMA: u32 = 1;
/// Frontier model used for "X% of ..." when the caller does not pick one.
pub const DEFAULT_REFERENCE: &str = "claude-opus-5-5";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HubData {
    pub schema: u32,
    /// Dataset version, e.g. "2026.11.30".
    pub version: String,
    /// ISO date the data was last checked.
    pub updated: String,
    pub index: IndexInfo,
    pub models: Vec<HubModel>,
    pub frontier: Vec<FrontierModel>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IndexInfo {
    pub name: String,
    pub version: String,
    pub url: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Score {
    pub value: f64,
    /// The Artificial Analysis entry the value comes from, e.g. "Qwen3.8 27B (Xhigh)".
    pub variant: String,
    pub index_version: String,
    pub source_url: String,
    pub as_of: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Scores {
    pub aa_intelligence: Option<Score>,
    #[serde(default)]
    pub aa_coding: Option<Score>,
    #[serde(default)]
    pub aa_math: Option<Score>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct QuantFile {
    pub path: String,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Quant {
    pub label: String,
    /// Sum of `files`.
    pub bytes: u64,
    /// The part of `bytes` the engine leaves on disk: lookup tables read a few rows per token
    /// (DeepSeek's Engram file). Absent for models without one.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub lookup_bytes: u64,
    /// One file, or every shard of a split GGUF in order, then the lookup table when there is one.
    pub files: Vec<QuantFile>,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

impl Quant {
    /// What VRAM and RAM have to hold: the download less the tables that stay on disk.
    pub fn memory_bytes(&self) -> u64 {
        self.bytes.saturating_sub(self.lookup_bytes)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Gguf {
    pub repo: String,
    pub quants: Vec<Quant>,
    /// Vision projector needed for image input, when the model has one.
    #[serde(default)]
    pub mmproj: Option<QuantFile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Settings {
    pub context: u64,
    pub temperature: Option<f64>,
    pub top_p: Option<f64>,
    pub top_k: Option<u64>,
    /// "hybrid" (can switch), "always", "effort" (reasoning effort levels) or "none".
    pub thinking: String,
    /// "off" or "on": what Anvil starts with.
    pub thinking_default: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Popularity {
    pub hf_downloads_30d: Option<u64>,
    pub source_url: String,
    pub as_of: String,
}

/// One MLX build of a hub model: a whole Hugging Face repo (config, tokenizer, safetensors
/// shards), downloaded as a folder. `bits`, `group_size` and `mode` are the repo's
/// `config.json` `quantization` block (`mode` is `affine` when the config has none).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MlxBuild {
    /// "4bit", "8bit" or "MXFP4".
    pub label: String,
    pub repo: String,
    /// Every file in the repo except dotfiles (what Anvil downloads).
    pub bytes: u64,
    pub bits: u32,
    pub group_size: u32,
    #[serde(default = "affine")]
    pub mode: String,
}

fn affine() -> String {
    "affine".into()
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HubModel {
    pub id: String,
    pub family: String,
    pub name: String,
    pub publisher: String,
    pub base_repo: String,
    pub params_b: Option<f64>,
    /// Active parameters per token for mixture-of-experts models; `None` for dense or unknown.
    pub active_params_b: Option<f64>,
    pub context: u64,
    pub license: String,
    pub released: Option<String>,
    pub modalities: Vec<String>,
    pub strengths: Vec<String>,
    pub gguf: Gguf,
    pub ollama: Option<String>,
    pub lmstudio: Option<String>,
    /// MLX builds of the same weights (safetensors repos for `mlx_lm.server`), smallest first.
    /// Absent in older datasets.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mlx: Vec<MlxBuild>,
    pub settings: Settings,
    pub popularity: Popularity,
    pub scores: Scores,
    #[serde(default)]
    pub notes: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FrontierModel {
    pub id: String,
    pub name: String,
    pub organization: String,
    pub released: Option<String>,
    pub open_weights: bool,
    pub scores: Scores,
}

/// Parse and check a dataset: known schema, at least one model, unique ids, every quant has files.
pub fn parse(body: &str) -> Result<HubData> {
    let data: HubData = serde_json::from_str(body)?;
    if data.schema == 0 || data.schema > SCHEMA {
        return Err(Error::Parse(format!("unsupported model hub schema {}", data.schema)));
    }
    if data.models.is_empty() {
        return Err(Error::Parse("model hub has no models".into()));
    }
    let mut ids: Vec<&str> = data.models.iter().map(|m| m.id.as_str()).collect();
    ids.sort_unstable();
    if ids.windows(2).any(|w| w[0] == w[1]) {
        return Err(Error::Parse("duplicate model id in model hub".into()));
    }
    manifest::validate(&data)?;
    if let Some(b) = data.models.iter().flat_map(|m| m.mlx.iter()).find(|b| !super::mlx::valid_repo_id(&b.repo) || b.bits == 0 || b.bytes == 0) {
        return Err(Error::Parse(format!("MLX build {} is not a repo id with bits and bytes", b.repo)));
    }
    Ok(data)
}

/// The dataset compiled into this build.
pub fn bundled() -> HubData {
    parse(BUNDLED_JSON).expect("bundled data/models.json is valid")
}

pub fn cache_path(home: &Path) -> PathBuf {
    home.join("hub").join("models.json")
}

/// The newer of the cached copy (if it exists and parses) and the bundled dataset, by `updated`.
pub fn load(home: &Path) -> HubData {
    let bundled = bundled();
    match std::fs::read_to_string(cache_path(home)).ok().and_then(|s| parse(&s).ok()) {
        Some(cached) if cached.updated > bundled.updated => cached,
        _ => bundled,
    }
}

/// Validate a downloaded dataset and write it to the cache. Returns the parsed data.
pub fn store_refreshed(home: &Path, body: &str) -> Result<HubData> {
    let data = parse(body)?;
    let path = cache_path(home);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, body)?;
    Ok(data)
}

/// Fetch `url` (normally `release_data_url("models.json")`) and cache it. The cache is only replaced by a valid file.
pub async fn refresh(home: &Path, url: &str) -> Result<HubData> {
    let resp = reqwest::Client::builder()
        .user_agent(concat!("anvil/", env!("CARGO_PKG_VERSION")))
        .build()?
        .get(url)
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{} returned {}", url, resp.status())));
    }
    let body = resp.text().await?;
    store_refreshed(home, &body)
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum HubSort {
    #[default]
    Intelligence,
    /// Prefer GPU headroom, then popularity within each fit class.
    Fit,
    /// Smallest download first.
    Size,
    Popularity,
    Newest,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct HubFilter {
    /// Keep models with at least one quant estimated to fit, including CPU offload.
    pub fits_only: bool,
    /// One of the `strengths` values, e.g. "coding".
    pub strength: Option<String>,
    /// "permissive" (Apache-2.0 or MIT) or an exact license id.
    pub license: Option<String>,
    /// Case-insensitive match on name, family, publisher or id.
    pub query: Option<String>,
    pub sort: HubSort,
    /// Frontier model id for the comparison; `DEFAULT_REFERENCE` when empty.
    pub reference: Option<String>,
    /// Extra Discover criteria applied alongside the library inventory by screen::apply.
    pub requirements: screen::Requirements,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct QuantFit {
    pub label: String,
    pub bytes: u64,
    pub fit: FitLabel,
    /// Filled in by the caller from the library scan.
    pub downloaded: bool,
    /// Filled only by Discover. Contains no user paths.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inventory: Option<manifest::Inventory>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HubEntry {
    pub model: HubModel,
    pub quants: Vec<QuantFit>,
    /// Best label over all quants.
    pub best_fit: FitLabel,
    /// Model score as a percentage of the reference frontier model's score.
    pub pct_of_reference: Option<f64>,
}

fn fit_rank(f: FitLabel) -> u8 {
    match f {
        FitLabel::Fits => 0,
        FitLabel::Tight => 1,
        FitLabel::Offload => 2,
        FitLabel::TooBig => 3,
    }
}

/// The best fit label among `quants`; `TooBig` when there are none.
pub fn best_fit(quants: &[QuantFit]) -> FitLabel {
    quants.iter().map(|q| q.fit).min_by_key(|f| fit_rank(*f)).unwrap_or(FitLabel::TooBig)
}

pub fn is_permissive(license: &str) -> bool {
    matches!(license.to_ascii_lowercase().as_str(), "apache-2.0" | "mit")
}

/// `score / reference * 100`, or `None` when either is missing or the reference is not positive.
pub fn percent_of(score: Option<f64>, reference: Option<f64>) -> Option<f64> {
    match (score, reference) {
        (Some(s), Some(r)) if r > 0.0 => Some(s / r * 100.0),
        _ => None,
    }
}

pub fn intelligence(m: &HubModel) -> Option<f64> {
    m.scores.aa_intelligence.as_ref().map(|s| s.value)
}

/// The frontier model to compare against: `id` when it exists, else `DEFAULT_REFERENCE`, else
/// the highest-scoring frontier entry.
pub fn reference<'a>(data: &'a HubData, id: Option<&str>) -> Option<&'a FrontierModel> {
    let by_id = |want: &str| data.frontier.iter().find(|f| f.id == want);
    id.filter(|s| !s.is_empty())
        .and_then(by_id)
        .or_else(|| by_id(DEFAULT_REFERENCE))
        .or_else(|| {
            data.frontier.iter().max_by(|a, b| {
                let (x, y) = (a.scores.aa_intelligence.as_ref().map(|s| s.value), b.scores.aa_intelligence.as_ref().map(|s| s.value));
                x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal)
            })
        })
}

/// "Qwen3.8 27B scores 34% of Claude Opus 5.5 on the index", or `None` without both scores.
pub fn comparison_text(m: &HubModel, reference: &FrontierModel) -> Option<String> {
    let pct = percent_of(intelligence(m), reference.scores.aa_intelligence.as_ref().map(|s| s.value))?;
    Some(format!("{} scores {:.0}% of {} on the index", m.name, pct, reference.name))
}

fn matches(m: &HubModel, best: FitLabel, f: &HubFilter) -> bool {
    if f.fits_only && best == FitLabel::TooBig {
        return false;
    }
    if let Some(s) = f.strength.as_deref().filter(|s| !s.is_empty()) {
        if !m.strengths.iter().any(|x| x.eq_ignore_ascii_case(s)) {
            return false;
        }
    }
    if let Some(l) = f.license.as_deref().filter(|s| !s.is_empty()) {
        let ok = if l.eq_ignore_ascii_case("permissive") { is_permissive(&m.license) } else { m.license.eq_ignore_ascii_case(l) };
        if !ok {
            return false;
        }
    }
    if let Some(q) = f.query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let q = q.to_lowercase();
        let hay = [&m.name, &m.family, &m.publisher, &m.id, &m.gguf.repo, &m.base_repo];
        if !hay.iter().any(|h| h.to_lowercase().contains(&q)) {
            return false;
        }
    }
    true
}

fn smallest(m: &HubEntry) -> u64 {
    m.quants.iter().map(|q| q.bytes).min().unwrap_or(u64::MAX)
}

fn downloads(m: &HubModel) -> u64 {
    m.popularity.hf_downloads_30d.unwrap_or(0)
}

/// Rank in place. Intelligence: score descending, unscored last, ties by popularity.
/// Size: smallest quant ascending. Popularity: downloads descending. Newest: release date descending.
/// Every order falls back to the model name so results are stable.
pub fn rank(entries: &mut [HubEntry], sort: HubSort) {
    use std::cmp::Ordering;
    entries.sort_by(|a, b| {
        let (ma, mb) = (&a.model, &b.model);
        let primary = match sort {
            HubSort::Intelligence => match (intelligence(ma), intelligence(mb)) {
                (Some(x), Some(y)) => y.partial_cmp(&x).unwrap_or(Ordering::Equal),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => Ordering::Equal,
            }
            .then_with(|| downloads(mb).cmp(&downloads(ma))),
            HubSort::Fit => fit_rank(a.best_fit).cmp(&fit_rank(b.best_fit)).then_with(|| downloads(mb).cmp(&downloads(ma))),
            HubSort::Size => smallest(a).cmp(&smallest(b)),
            HubSort::Popularity => downloads(mb).cmp(&downloads(ma)),
            HubSort::Newest => mb.released.cmp(&ma.released),
        };
        primary.then_with(|| ma.name.cmp(&mb.name))
    });
}

/// Use the same GPU share and remaining RAM as the library and suggested models.
/// Return that budget with the results so download warnings use the same numbers.
pub fn for_hardware(data: &HubData, hw: &crate::hardware::HardwareInfo, share: Option<f64>, filter: &HubFilter) -> (Vec<HubEntry>, super::fit::MemoryBudget) {
    let budget = super::fit::memory_budget(hw, share);
    (entries(data, budget.vram_bytes, budget.ram_bytes, filter), budget)
}

/// Fit every quant against this machine, filter and rank.
pub fn entries(data: &HubData, vram_bytes: u64, ram_bytes: u64, filter: &HubFilter) -> Vec<HubEntry> {
    let reference_score =
        reference(data, filter.reference.as_deref()).and_then(|r| r.scores.aa_intelligence.as_ref()).map(|s| s.value);
    let mut out: Vec<HubEntry> = data
        .models
        .iter()
        .filter_map(|m| {
            let quants: Vec<QuantFit> = m
                .gguf
                .quants
                .iter()
                .map(|q| QuantFit { label: q.label.clone(), bytes: q.bytes, fit: fit_label(q.memory_bytes(), vram_bytes, ram_bytes), downloaded: false, inventory: None })
                .collect();
            let best = best_fit(&quants);
            matches(m, best, filter).then(|| HubEntry {
                pct_of_reference: percent_of(intelligence(m), reference_score),
                model: m.clone(),
                quants,
                best_fit: best,
            })
        })
        .collect();
    rank(&mut out, filter.sort);
    out
}

/// Look up a model and one of its quants by label.
pub fn find_quant<'a>(data: &'a HubData, model_id: &str, label: &str) -> Option<(&'a HubModel, &'a Quant)> {
    let m = data.models.iter().find(|m| m.id == model_id)?;
    let q = m.gguf.quants.iter().find(|q| q.label == label)?;
    Some((m, q))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1_000_000_000;

    fn fixture() -> HubData {
        parse(include_str!("../../tests/fixtures/hub_models.json")).unwrap()
    }

    fn ids(e: &[HubEntry]) -> Vec<&str> {
        e.iter().map(|x| x.model.id.as_str()).collect()
    }

    #[test]
    fn bundled_dataset_is_valid_and_cited() {
        let d = bundled();
        assert_eq!(d.schema, SCHEMA);
        assert!(d.models.len() >= 25, "expected 25+ models, got {}", d.models.len());
        assert!(!d.frontier.is_empty());
        for m in &d.models {
            assert!(m.gguf.repo.contains('/'), "{}", m.id);
            assert!(!m.gguf.quants.is_empty(), "{}", m.id);
            for q in &m.gguf.quants {
                assert_eq!(q.bytes, q.files.iter().map(|f| f.bytes).sum::<u64>(), "{} {}", m.id, q.label);
                assert!(q.files.iter().all(|f| f.path.to_lowercase().ends_with(".gguf") && f.bytes > 0));
            }
            assert!(["hybrid", "always", "effort", "none"].contains(&m.settings.thinking.as_str()), "{}", m.id);
            if let Some(s) = &m.scores.aa_intelligence {
                assert!(s.source_url.starts_with("https://artificialanalysis.ai/"), "{}", m.id);
                assert!(!s.as_of.is_empty() && (0.0..=100.0).contains(&s.value));
            }
        }
        for f in &d.frontier {
            let s = f.scores.aa_intelligence.as_ref().expect("frontier entries carry a score");
            assert!(s.source_url.starts_with("https://artificialanalysis.ai/"));
        }
        assert!(d.frontier.iter().any(|f| f.id == DEFAULT_REFERENCE));
        assert!(!BUNDLED_JSON.contains('\u{2014}'), "no em dashes in the dataset");
    }

    #[test]
    fn parse_rejects_bad_files() {
        assert!(parse("not json").is_err());
        let mut d = fixture();
        d.schema = SCHEMA + 1;
        assert!(parse(&serde_json::to_string(&d).unwrap()).is_err());
        let mut d = fixture();
        d.models.clear();
        assert!(parse(&serde_json::to_string(&d).unwrap()).is_err());
        let mut d = fixture();
        let dup = d.models[0].clone();
        d.models.push(dup);
        assert!(parse(&serde_json::to_string(&d).unwrap()).is_err());
    }

    #[test]
    fn fits_and_filters() {
        let d = fixture();
        // 12 GB GPU, 32 GB RAM.
        let all = entries(&d, 12 * GB, 32 * GB, &HubFilter::default());
        assert_eq!(all.len(), 4);
        let small = all.iter().find(|e| e.model.id == "small").unwrap();
        assert_eq!(small.best_fit, FitLabel::Fits);
        assert_eq!(small.quants[1].fit, FitLabel::Fits);
        let huge = all.iter().find(|e| e.model.id == "huge").unwrap();
        assert_eq!(huge.best_fit, FitLabel::TooBig);

        let fits = entries(&d, 12 * GB, 32 * GB, &HubFilter { fits_only: true, ..Default::default() });
        assert!(!ids(&fits).contains(&"huge"));
        assert_eq!(fits.len(), 3);

        let coding = entries(&d, 0, 0, &HubFilter { strength: Some("Coding".into()), ..Default::default() });
        assert_eq!(ids(&coding), vec!["huge", "mid"]);

        let open = entries(&d, 0, 0, &HubFilter { license: Some("permissive".into()), ..Default::default() });
        assert!(!ids(&open).contains(&"llama"));
        let exact = entries(&d, 0, 0, &HubFilter { license: Some("LicenseRef-Llama-3.1-Community".into()), ..Default::default() });
        assert_eq!(ids(&exact), vec!["llama"]);

        let q = entries(&d, 0, 0, &HubFilter { query: Some("acme".into()), ..Default::default() });
        assert_eq!(ids(&q), vec!["mid", "small"]);
    }

    #[test]
    fn lookup_tables_stay_on_disk() {
        let mut d = fixture();
        let huge = d.models.iter_mut().find(|m| m.id == "huge").unwrap();
        for q in &mut huge.gguf.quants {
            q.lookup_bytes = q.bytes - 20 * GB;
        }
        let all = entries(&d, 12 * GB, 32 * GB, &HubFilter::default());
        let huge = all.iter().find(|e| e.model.id == "huge").unwrap();
        assert_eq!(huge.best_fit, FitLabel::Offload, "20 GB to hold in memory, whatever the download size");
        assert!(huge.quants[0].bytes > 20 * GB, "the download size still counts every file");
    }

    #[test]
    fn unified_fit_keeps_the_model_but_grades_each_variant_once() {
        use crate::engines::install::GpuVendor;
        use crate::hardware::{Gpu, HardwareInfo};

        let gib = 1_u64 << 30;
        let hw = HardwareInfo {
            os: "macOS".into(), os_version: None, cpu_brand: "M4".into(), cpu_cores: 10, cpu_threads: 10,
            ram_total_bytes: 24 * gib, ram_available_bytes: 12 * gib, disks: vec![],
            gpus: vec![Gpu {
                name: "M4".into(), vendor: GpuVendor::Apple, vram_total_mb: 18 * 1024, unified: true,
                vram_used_mb: None, driver: None, utilization_pct: None, temperature_c: None,
            }],
        };
        let mut data = fixture();
        let variants = &mut data.models[0].gguf.quants;
        let first = variants[0].clone();
        *variants = [194, 270, 328].into_iter().map(|n| Quant {
            label: format!("Q{n}"), bytes: n * gib / 10, ..first.clone()
        }).collect();
        let filter = HubFilter { fits_only: true, sort: HubSort::Fit, ..Default::default() };
        let (list, budget) = for_hardware(&data, &hw, None, &filter);
        assert_eq!((budget.vram_bytes, budget.ram_bytes), (18 * gib, 6 * gib));
        assert_eq!(ids(&list), ["llama", "mid", "small"]);
        let mixed = &list[2];
        assert_eq!(mixed.best_fit, FitLabel::Offload);
        assert_eq!(mixed.quants.iter().map(|q| q.fit).collect::<Vec<_>>(), [FitLabel::Offload, FitLabel::TooBig, FitLabel::TooBig]);
        let (custom, _) = for_hardware(&data, &hw, Some(0.9), &filter);
        assert_eq!(custom.iter().find(|e| e.model.id == "small").unwrap().best_fit, FitLabel::Tight);
    }

    #[test]
    fn ranking() {
        let d = fixture();
        let by = |sort| ids(&entries(&d, 0, 0, &HubFilter { sort, ..Default::default() })).into_iter().map(String::from).collect::<Vec<_>>();
        // huge 30, mid 20, then unscored by downloads: llama (900) before small (500).
        assert_eq!(by(HubSort::Intelligence), vec!["huge", "mid", "llama", "small"]);
        assert_eq!(by(HubSort::Size), vec!["small", "llama", "mid", "huge"]);
        assert_eq!(by(HubSort::Popularity), vec!["llama", "small", "mid", "huge"]);
        assert_eq!(by(HubSort::Newest), vec!["huge", "mid", "small", "llama"]);
    }

    #[test]
    fn frontier_comparison() {
        let d = fixture();
        let opus = reference(&d, None).unwrap();
        assert_eq!(opus.id, "claude-opus-5-5");
        assert_eq!(reference(&d, Some("gpt-x")).unwrap().id, "gpt-x");
        assert_eq!(reference(&d, Some("missing")).unwrap().id, "claude-opus-5-5");
        let e = entries(&d, 0, 0, &HubFilter::default());
        let mid = e.iter().find(|x| x.model.id == "mid").unwrap();
        assert!((mid.pct_of_reference.unwrap() - 40.0).abs() < 1e-9);
        assert_eq!(e.iter().find(|x| x.model.id == "small").unwrap().pct_of_reference, None);
        assert_eq!(comparison_text(&mid.model, opus).unwrap(), "Mid Model scores 40% of Claude Opus 5.5 on the index");
        let vs_gpt = entries(&d, 0, 0, &HubFilter { reference: Some("gpt-x".into()), ..Default::default() });
        let mid = vs_gpt.iter().find(|x| x.model.id == "mid").unwrap();
        assert!((mid.pct_of_reference.unwrap() - 25.0).abs() < 1e-9);
        assert_eq!(percent_of(Some(1.0), Some(0.0)), None);
        assert_eq!(percent_of(None, Some(10.0)), None);
    }

    #[test]
    fn best_fit_and_licenses() {
        let q = |fit| QuantFit { label: "x".into(), bytes: 1, fit, downloaded: false, inventory: None };
        assert_eq!(best_fit(&[]), FitLabel::TooBig);
        assert_eq!(best_fit(&[q(FitLabel::Offload), q(FitLabel::Tight)]), FitLabel::Tight);
        assert!(is_permissive("Apache-2.0"));
        assert!(is_permissive("MIT"));
        assert!(!is_permissive("LicenseRef-Llama-3.1-Community"));
    }

    #[test]
    fn cache_prefers_newer_valid_copy() {
        let dir = tempfile::tempdir().unwrap();
        // No cache: bundled.
        assert_eq!(load(dir.path()).version, bundled().version);
        // An older valid cache loses to the bundled copy.
        let mut old = fixture();
        old.updated = "2000-01-01".into();
        store_refreshed(dir.path(), &serde_json::to_string(&old).unwrap()).unwrap();
        assert_eq!(load(dir.path()).version, bundled().version);
        // A newer one wins.
        let mut new = fixture();
        new.updated = "2999-01-01".into();
        new.version = "from-cache".into();
        store_refreshed(dir.path(), &serde_json::to_string(&new).unwrap()).unwrap();
        assert_eq!(load(dir.path()).version, "from-cache");
        // An invalid download never replaces the cache.
        assert!(store_refreshed(dir.path(), "{broken").is_err());
        assert_eq!(load(dir.path()).version, "from-cache");
        // A corrupt cache file falls back to bundled.
        std::fs::write(cache_path(dir.path()), "garbage").unwrap();
        assert_eq!(load(dir.path()).version, bundled().version);
    }

    #[test]
    fn find_quant_by_label() {
        let d = fixture();
        let (m, q) = find_quant(&d, "huge", "Q2_K").unwrap();
        assert_eq!(m.id, "huge");
        assert_eq!(q.files.len(), 2);
        assert!(find_quant(&d, "huge", "nope").is_none());
    }
}
